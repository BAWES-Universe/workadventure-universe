import { randomUUID } from "crypto";
import type { PrivateCallEvent, PrivateCallHistory } from "@workadventure/messages";
import { grantPrivateSpace, revokePrivateSpace } from "./Grants";

export interface CallSocket {
    getUserData(): {
        userUuid: string;
        name: string;
        disconnecting: boolean;
        isLogged: boolean;
    };
}

interface Side<S> {
    uuid: string;
    name: string;
    socket?: S;
    page: string;
}

interface Session<S> {
    id: string;
    from: Side<S>;
    to: Side<S>;
    friend: boolean;
    chatId: string;
    space: string;
    answered?: number;
    timer?: ReturnType<typeof setTimeout>;
    deadline: number;
}

export interface Permission {
    allowed: boolean;
    isFriend: boolean;
    targetUuid?: string;
    name?: string | null;
    chatId?: string | null;
}

interface Pending {
    from: string;
    // What the caller asked for: an account id, or a chat address only Orbit can resolve.
    target: string;
    cancelled: boolean;
    // Accounts whose calls changed while Orbit was still answering.
    changed: Set<string>;
}

export interface Dependencies<S> {
    sockets(uuid: string): S[];
    quiet(socket: S): boolean;
    // A running call is not ended by the other person closing their door to new calls.
    check(from: string, target: string, running?: boolean): Promise<Permission>;
    event(socket: S, event: PrivateCallEvent): void;
    record(socket: S, history: PrivateCallHistory): void;
    evict(socket: S, space: string): Promise<void>;
    ringMs: number;
    waits: number[];
    forgetMs: number;
}

// Same disconnect window as Matrix voice calls (ICE_DISCONNECTED_TIMEOUT).
// https://github.com/matrix-org/matrix-js-sdk/blob/develop/src/webrtc/call.ts
export const RECONNECT_MS = 30_000;

// Like FriendsPresence, one pusher owns every tab for both accounts. Multi-process routing
// needs a shared arbiter before either service can be split across pushers.
export class CallRings<S extends CallSocket> {
    private readonly current = new Map<string, Session<S>>();
    private readonly attempts = new Map<string, { count: number; last: number; until: number }>();
    private readonly pending = new Set<Pending>();
    private readonly deps: Dependencies<S>;

    constructor(deps: Dependencies<S>) {
        this.deps = deps;
    }

    private open(socket: S): boolean {
        const data = socket.getUserData();
        return data.isLogged && !data.disconnecting && this.deps.sockets(data.userUuid).includes(socket);
    }

    private live(call: Session<S>): boolean {
        return this.current.get(call.from.uuid) === call;
    }

    async start(socket: S, target: string, page: string): Promise<string> {
        const { userUuid: from, name } = socket.getUserData();
        if (!target || !this.open(socket) || !page) return "denied";
        const request: Pending = { from, target, cancelled: false, changed: new Set() };
        this.pending.add(request);
        let permission: Permission;
        try {
            permission = await this.deps.check(from, target);
        } finally {
            this.pending.delete(request);
        }
        const to = permission.targetUuid;
        if (!permission.allowed || !to || from === to || !this.open(socket)) return "denied";
        if (request.cancelled || request.changed.has(to)) return "denied";

        // No await between looking up the pair and claiming both accounts.
        const other = this.current.get(from);
        if (other) {
            if (other.from.uuid === to && other.answered === undefined) {
                return this.answer(socket, other.id, page);
            }
            return "busy";
        }
        const now = Date.now();
        const key = JSON.stringify([from, to]);
        for (const [pair, attempt] of this.attempts) {
            if (now - attempt.last >= this.deps.forgetMs) this.attempts.delete(pair);
        }
        const previous = this.attempts.get(key);
        if (previous && now < previous.until) return "wait";
        const call: Session<S> = {
            id: randomUUID(),
            from: { uuid: from, socket, name, page },
            to: { uuid: to, name: permission.name ?? "", page: "" },
            chatId: permission.chatId ?? "",
            friend: permission.isFriend,
            space: "",
            deadline: now + this.deps.ringMs,
        };
        this.current.set(from, call);
        const tabs = this.deps.sockets(to);
        const unavailable = !tabs.length || this.current.has(to) || tabs.some((tab) => this.deps.quiet(tab));
        if (!unavailable) this.current.set(to, call);
        this.emit(call, socket, "ringing");
        if (unavailable) {
            this.finish(call, "missed");
            return "ok";
        }
        call.timer = setTimeout(() => this.finish(call, "missed"), this.deps.ringMs);
        for (const tab of tabs) this.emit(call, tab, "incoming");
        return "ok";
    }

    private async recheck(call: Session<S>): Promise<boolean> {
        let approved: Permission;
        try {
            approved = await this.deps.check(call.from.uuid, call.to.uuid, call.answered !== undefined);
        } catch (error) {
            this.finish(call, "ended");
            throw error;
        }
        if (!this.live(call)) return false;
        if (!approved.allowed || approved.targetUuid !== call.to.uuid) {
            this.finish(call, "ended");
            return false;
        }
        call.friend = approved.isFriend;
        return true;
    }

    async answer(socket: S, id: string, page: string): Promise<string> {
        const uuid = socket.getUserData().userUuid;
        const call = this.current.get(uuid);
        if (!call || call.id !== id || call.to.uuid !== uuid || call.answered !== undefined || !page) return "gone";
        if (!(await this.recheck(call)) || !this.open(socket) || call.answered !== undefined) return "gone";
        if (Date.now() >= call.deadline || this.deps.sockets(uuid).some((tab) => this.deps.quiet(tab))) {
            this.finish(call, "missed");
            return "gone";
        }
        if (!call.from.socket || !this.open(call.from.socket)) {
            this.finish(call, "ended");
            return "gone";
        }
        this.attempts.delete(JSON.stringify([call.from.uuid, uuid]));
        call.to.socket = socket;
        call.to.page = page;
        call.answered = Date.now();
        this.connect(call);
        return "ok";
    }

    stop(socket: S, id: string, decline: boolean): string {
        const uuid = socket.getUserData().userUuid;
        const call = this.current.get(uuid);
        if (!call || call.id !== id || !this.open(socket)) return "gone";
        if (decline) {
            if (call.to.uuid !== uuid || call.answered !== undefined) return "gone";
            this.finish(call, "missed");
        } else {
            if (call.from.socket !== socket && call.to.socket !== socket) return "gone";
            this.finish(call, "ended");
        }
        return "ok";
    }

    async sync(socket: S, page: string, moveId?: string): Promise<string> {
        const uuid = socket.getUserData().userUuid;
        const call = this.current.get(uuid);
        if (!call || !this.open(socket) || !page || (moveId && moveId !== call.id)) return "gone";
        if (call.answered === undefined) {
            if (moveId) return "gone";
            if (call.to.uuid === uuid) {
                if (this.deps.quiet(socket) || Date.now() >= call.deadline) this.finish(call, "missed");
                else this.emit(call, socket, "incoming");
            } else if (call.from.socket === socket) this.emit(call, socket, "ringing");
            return "ok";
        }
        const side = call.from.uuid === uuid ? call.from : call.to;
        if (moveId || (!side.socket && side.page === page)) {
            const previous = side.socket;
            if (!(await this.recheck(call)) || !this.open(socket) || side.socket !== previous) return "gone";
            if (call.timer && Date.now() >= call.deadline) {
                this.finish(call, "ended");
                return "gone";
            }
            this.revoke(call);
            side.socket = socket;
            side.page = page;
            this.connect(call);
        } else this.show(call, socket);
        return "ok";
    }

    private connect(call: Session<S>): void {
        if (call.from.socket && call.to.socket) {
            clearTimeout(call.timer);
            call.timer = undefined;
            call.space = "private-call-" + randomUUID();
            grantPrivateSpace(call.from.socket.getUserData(), call.space);
            grantPrivateSpace(call.to.socket.getUserData(), call.space);
        }
        for (const side of [call.from, call.to]) {
            for (const tab of this.deps.sockets(side.uuid)) this.show(call, tab);
        }
    }

    private show(call: Session<S>, socket: S): void {
        const owner = call.from.socket === socket || call.to.socket === socket;
        this.emit(call, socket, owner ? (call.space ? "active" : "reconnecting") : "elsewhere");
    }

    private revoke(call: Session<S>): void {
        if (!call.space) return;
        for (const side of [call.from, call.to]) {
            if (!side.socket) continue;
            revokePrivateSpace(side.socket.getUserData(), call.space);
            if (!side.socket.getUserData().disconnecting) {
                void this.deps.evict(side.socket, call.space).catch(() => console.warn("Private call leave failed"));
            }
        }
        call.space = "";
    }

    closed(socket: S): void {
        const uuid = socket.getUserData().userUuid;
        const call = this.current.get(uuid);
        if (!call) return;
        const side = call.from.uuid === uuid ? call.from : call.to;
        if (call.answered === undefined) {
            if (side === call.from && side.socket === socket) this.finish(call, "ended");
            else if (side === call.to && !this.deps.sockets(uuid).length) this.finish(call, "missed");
            return;
        }
        if (side.socket !== socket) return;
        this.revoke(call);
        side.socket = undefined;
        if (!call.timer) {
            call.deadline = Date.now() + RECONNECT_MS;
            call.timer = setTimeout(() => this.finish(call, "ended"), RECONNECT_MS);
        }
        this.connect(call);
    }

    quiet(uuid: string): void {
        const call = this.current.get(uuid);
        if (call?.to.uuid === uuid && call.answered === undefined) this.finish(call, "missed");
    }

    // A block or consent change must win even when a start is resolving a Matrix alias. Only the starts made
    // by these people or towards them: anyone else's call has nothing to do with this change.
    private cancelStarts(uuid: string, peer?: string): void {
        const people = peer ? [uuid, peer] : [uuid];
        for (const request of this.pending) {
            if (people.includes(request.from) || people.includes(request.target)) request.cancelled = true;
            // The address may still turn out to be theirs: start() checks once Orbit has answered.
            else for (const person of people) request.changed.add(person);
        }
    }

    changed(uuid: string, peer?: string, blocked = false): void {
        this.cancelStarts(uuid, peer);
        const call = this.current.get(uuid);
        if (!call || (peer && peer !== call.from.uuid && peer !== call.to.uuid)) return;
        if (blocked) this.finish(call, "blocked");
        else void this.recheck(call).catch(() => undefined);
    }

    // "Stop" beside one person ends a call or a ring with them at once, whoever started it.
    stopped(uuid: string, peer: string): void {
        this.cancelStarts(uuid, peer);
        const call = this.current.get(uuid);
        if (call && (call.from.uuid === peer || call.to.uuid === peer)) this.finish(call, "ended");
    }

    private emit(call: Session<S>, socket: S, phase: string): void {
        const caller = socket.getUserData().userUuid === call.from.uuid;
        const peer = caller ? call.to : call.from;
        this.deps.event(socket, {
            callId: call.id,
            phase,
            peerUuid: peer.uuid,
            name: peer.name,
            chatId: caller ? call.chatId : "",
            isFriend: call.friend,
            spaceName: phase === "active" ? call.space : "",
            startedAt: call.answered ?? call.deadline - this.deps.ringMs,
        });
    }

    private finish(call: Session<S>, reason: "ended" | "blocked" | "missed"): void {
        if (!this.live(call)) return;
        clearTimeout(call.timer);
        this.revoke(call);
        const missed = reason === "missed";
        const notifyTarget = this.current.get(call.to.uuid) === call;
        this.current.delete(call.from.uuid);
        if (notifyTarget) this.current.delete(call.to.uuid);
        if (missed) {
            const key = JSON.stringify([call.from.uuid, call.to.uuid]);
            const count = (this.attempts.get(key)?.count ?? 0) + 1;
            const wait = this.deps.waits[Math.min(count, this.deps.waits.length) - 1];
            this.attempts.set(key, { count, last: Date.now(), until: Date.now() + wait });
        }
        for (const tab of this.deps.sockets(call.from.uuid)) {
            this.emit(call, tab, tab === call.from.socket && missed ? "missed" : "ended");
        }
        if (notifyTarget) {
            for (const tab of this.deps.sockets(call.to.uuid)) this.emit(call, tab, "ended");
        }
        const writer = call.from.socket ?? this.deps.sockets(call.from.uuid)[0];
        if (writer && this.open(writer) && reason !== "blocked" && (missed || call.answered !== undefined)) {
            this.deps.record(writer, {
                callId: call.id,
                chatId: call.chatId,
                callerName: call.from.name,
                missed,
                durationMs: call.answered === undefined ? 0 : Math.max(0, Date.now() - call.answered),
            });
        }
    }
}
