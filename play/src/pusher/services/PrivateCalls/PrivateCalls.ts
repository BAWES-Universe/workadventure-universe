import axios from "axios";
import { z } from "zod";
import type { AnswerMessage, FriendsUpdateMessage, PrivateCallAnswer, PrivateCallQuery } from "@workadventure/messages";
import { AvailabilityStatus } from "@workadventure/messages";
import { ADMIN_API_TOKEN, ADMIN_API_URL } from "../../enums/EnvironmentVariable";
import type { SocketData } from "../../models/Websocket/SocketData";
import { PerSocketRateLimiter } from "../FriendsService";
import { CallRings } from "./CallRings";
import { BUSY_STATUSES, DEFAULT_FORGET_AFTER_MS, DEFAULT_RING_MS, DEFAULT_WAITS_MS } from "./RingPolicy";

const permission = z.object({
    allowed: z.boolean(),
    allowedByMe: z.boolean(),
    isFriend: z.boolean().default(false),
    targetUuid: z.string().optional(),
    name: z.string().nullable().optional(),
    chatId: z.string().nullable().optional(),
});

const settings = z.object({
    changedUuid: z.string().optional(),
    callFrom: z.enum(["friends", "nobody"]),
    allowed: z.array(
        z.object({
            uuid: z.string(),
            name: z.string().nullable(),
            allowedAt: z.number(),
            isFriend: z.boolean(),
        })
    ),
});

interface Socket {
    getUserData(): SocketData;
}

interface Ports<S> {
    sockets(uuid: string): S[];
    send(socket: S, update: NonNullable<FriendsUpdateMessage["update"]>): void;
    evict(socket: S, space: string): Promise<void>;
}

function answer(result: string, fields?: Partial<PrivateCallAnswer>): AnswerMessage["answer"] {
    return {
        $case: "privateCallAnswer",
        privateCallAnswer: {
            result,
            allowed: false,
            isFriend: false,
            allowedByMe: false,
            targetUuid: "",
            callFrom: "",
            grants: [],
            ...fields,
        },
    };
}

async function orbit(
    userUuid: string,
    action: string,
    targetUuid?: string,
    callFrom?: string,
    running?: boolean
): Promise<unknown> {
    const response = await axios.post(
        `${ADMIN_API_URL}/api/friends/calls`,
        { userUuid, action, targetUuid, callFrom, running },
        {
            headers: { Authorization: ADMIN_API_TOKEN },
            // Same request budget as RoomConnection.query.
            // https://github.com/BAWES-Universe/workadventure-universe/blob/ef18ab67/play/src/front/Connection/RoomConnection.ts
            timeout: 15_000,
        }
    );
    return response.data;
}

export class PrivateCalls<S extends Socket> {
    private readonly rings: CallRings<S>;
    private readonly statuses = new WeakMap<S, AvailabilityStatus>();
    // The same action limits as ringLimiter and friendActionLimiter, with independent counters.
    // https://github.com/BAWES-Universe/workadventure-universe/blob/ef18ab67/play/src/pusher/services/SocketManager.ts
    private readonly starts = new PerSocketRateLimiter<S>(10, 60_000);
    private readonly writes = new PerSocketRateLimiter<S>(20, 60_000);

    constructor(private readonly ports: Ports<S>) {
        this.rings = new CallRings<S>({
            ...ports,
            check: async (uuid, target, running) =>
                permission.parse(await orbit(uuid, "check", target, undefined, running)),
            quiet: (s) => BUSY_STATUSES.includes(this.statuses.get(s) ?? s.getUserData().availabilityStatus),
            event: (s, privateCallEvent) => ports.send(s, { $case: "privateCallEvent", privateCallEvent }),
            record: (s, privateCallHistory) => ports.send(s, { $case: "privateCallHistory", privateCallHistory }),
            ringMs: DEFAULT_RING_MS,
            waits: DEFAULT_WAITS_MS,
            forgetMs: DEFAULT_FORGET_AFTER_MS,
        });
    }

    status(socket: S, status: AvailabilityStatus): void {
        if (status === AvailabilityStatus.UNCHANGED) return;
        this.statuses.set(socket, status);
        if (BUSY_STATUSES.includes(status)) this.rings.quiet(socket.getUserData().userUuid);
    }

    closed(socket: S): void {
        this.rings.closed(socket);
    }

    relationshipChanged(uuid: string, peer: string, blocked: boolean): void {
        this.rings.changed(uuid, peer, blocked);
    }

    async query(socket: S, query: PrivateCallQuery): Promise<AnswerMessage["answer"]> {
        const { userUuid, isLogged, disconnecting, callOnly } = socket.getUserData();
        if (!isLogged || callOnly || disconnecting || !ADMIN_API_URL || !ADMIN_API_TOKEN) return answer("absent");
        const { action, callId, targetUuid, pageId, callFrom } = query;
        try {
            switch (action) {
                case "start":
                    if (!this.starts.take(socket)) return answer("wait");
                    return answer(await this.rings.start(socket, targetUuid, pageId));
                case "answer":
                    return answer(await this.rings.answer(socket, callId, pageId));
                case "decline":
                case "leave":
                    return answer(this.rings.stop(socket, callId, action === "decline"));
                case "sync":
                    return answer(await this.rings.sync(socket, pageId));
                case "move":
                    if (!callId || !this.writes.take(socket)) return answer("denied");
                    return answer(await this.rings.sync(socket, pageId, callId));
                case "check": {
                    const value = permission.parse(await orbit(userUuid, action, targetUuid));
                    return answer("ok", {
                        allowed: value.allowed,
                        allowedByMe: value.allowedByMe,
                        isFriend: value.isFriend,
                        targetUuid: value.allowed ? value.targetUuid ?? "" : "",
                    });
                }
                case "settings":
                case "allow":
                case "stop":
                case "set": {
                    if (action !== "settings" && !this.writes.take(socket)) return answer("wait");
                    const value = settings.parse(await orbit(userUuid, action, targetUuid, callFrom));
                    if (action !== "settings") {
                        const peer = value.changedUuid;
                        if (action === "set") this.rings.changed(userUuid);
                        else if (action === "stop" && peer) this.rings.stopped(userUuid, peer);
                        // Only an invalidation. Do not disclose who changed a permission or why.
                        if (action === "allow" || action === "stop") {
                            if (peer) {
                                for (const tab of this.ports.sockets(peer)) {
                                    this.ports.send(tab, { $case: "privateCallsChanged", privateCallsChanged: {} });
                                }
                            }
                        }
                        for (const tab of this.ports.sockets(userUuid)) {
                            if (tab !== socket)
                                this.ports.send(tab, { $case: "privateCallsChanged", privateCallsChanged: {} });
                        }
                    }
                    return answer("ok", {
                        callFrom: value.callFrom,
                        grants: value.allowed.map((entry) => ({ ...entry, name: entry.name ?? "" })),
                    });
                }
                default:
                    return answer("denied");
            }
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return answer("absent");
            return answer("unavailable");
        }
    }
}
