import { randomBytes } from "crypto";
import type {
    MeetGuestView,
    MeetHostView,
    MeetKnockAnswer,
    MeetLinkView,
    MeetPass,
    MeetParticipantInfo,
} from "@workadventure/shared-utils/src/Meet/meet";
import { cleanGuestName } from "@workadventure/shared-utils/src/Meet/meet";

/**
 * The calls people join from a private link ("Meet now"), and the one place that decides who is in them.
 *
 * The rules, all enforced here and on the media server, never in the browser:
 * - the link is a secret code; it only lets a stranger ask to join;
 * - nobody gets a pass into the media room until the host lets them in, and each pass is for that room only;
 * - removing someone cuts them off and moves the call to a new media room, so the pass they still hold opens nothing;
 * - whoever stops being in (left, dropped) has to be let in again, and the media room is swept of anyone not let in
 *   (someone who comes back after being swept out costs the room: the call moves, as when someone is removed);
 * - the link stops when the host ends the call, when the host has gone, and at the end of its lifetime.
 *
 * In memory, like FriendsRings: a single pusher sees every player. A restart ends every link.
 */

export interface MeetMedia {
    /** Makes the room if it is not there yet. */
    createRoom(room: string, maxParticipants: number): Promise<void>;
    /** Closes the room, which disconnects everyone in it. */
    deleteRoom(room: string): Promise<void>;
    /** Who is connected to the room now, by identity. Undefined when the media server cannot be asked. */
    listIdentities(room: string): Promise<string[] | undefined>;
    removeParticipant(room: string, identity: string): Promise<void>;
    pass(
        room: string,
        participant: { identity: string; name: string; info: MeetParticipantInfo }
    ): Promise<Omit<MeetPass, "epoch">>;
}

export interface MeetSettings {
    /** How long a link works at the most, whatever happens (MEET_LINK_LIFETIME_MINUTES). */
    lifetimeMs: number;
    /** The most people a call holds, the host included, and the most who may wait at its door (MEET_MAX_PEOPLE). */
    maxPeople: number;
    /** How long a call stays when its host is neither in it nor asking about it (MEET_HOST_AWAY_MINUTES). */
    hostAwayMs: number;
    /** The longest name a guest may give (MAX_USERNAME_LENGTH). */
    maxNameLength: number;
    /** After this many "Not now", the same browser cannot ask again (MEET_MAX_DECLINES). */
    maxDeclines: number;
}

/** A waiting guest whose page has not asked for this long is not at the door right now: the host is not shown them. */
export const WAITING_AWAY_MS = 10_000;
/**
 * A guest let in who is neither in the media room nor asking for this long has left. It outlasts a network blip and the
 * media server's own 20 second departure wait.
 */
export const GUEST_AWAY_MS = 30_000;
export interface MeetHost {
    identifier: string;
    name: string;
}

type GuestStatus = "waiting" | "in" | "declined" | "left" | "removed";

interface Guest {
    id: string;
    secret: string;
    name: string;
    status: GuestStatus;
    returning: boolean;
    declines: number;
    /** How many times they were let in: each time they are someone new to the media server. */
    admissions: number;
    lastSeenAt: number;
    askedAt: number;
}

interface Call {
    code: string;
    host: MeetHost;
    hostIdentity: string;
    hostSeenAt: number;
    expiresAt: number;
    ended: boolean;
    room: string;
    epoch: number;
    guests: Map<string, Guest>;
    /** Who the sweep has put out of the media room. An honest browser does not come back with the same pass. */
    sweptOut: Set<string>;
}

export type MeetRefusal = "not_found" | "full";

export class MeetRefusedError extends Error {
    constructor(public readonly reason: MeetRefusal) {
        super(`Meet: ${reason}`);
        this.name = "MeetRefusedError";
    }
}

// 128 bits for what a stranger must not guess (OWASP asks for at least 64 bits for a session id)
const secretId = (): string => randomBytes(16).toString("base64url");
const shortId = (): string => randomBytes(9).toString("base64url");

export class MeetCalls {
    private readonly calls = new Map<string, Call>();
    /** Each host's latest call, running or not. Only that one is remembered, so making links cannot fill the memory. */
    private readonly latestByHost = new Map<string, Call>();
    private readonly now: () => number;

    constructor(private readonly media: MeetMedia, private readonly settings: MeetSettings, now?: () => number) {
        this.now = now ?? Date.now;
    }

    /** The host's live call, or a new one. A person has one call at a time, so one link to cancel. */
    async create(host: MeetHost): Promise<{ code: string; expiresAt: number; created: boolean }> {
        const current = this.latestByHost.get(host.identifier);
        if (current && this.live(current)) {
            current.hostSeenAt = this.now();
            return { code: current.code, expiresAt: current.expiresAt, created: false };
        }
        const name = cleanGuestName(host.name, this.settings.maxNameLength);
        const call: Call = {
            code: secretId(),
            host: { identifier: host.identifier, name },
            hostIdentity: `h_${shortId()}`,
            hostSeenAt: this.now(),
            expiresAt: this.now() + this.settings.lifetimeMs,
            ended: false,
            room: `meet_${secretId()}`,
            epoch: 1,
            guests: new Map(),
            sweptOut: new Set(),
        };
        await this.media.createRoom(call.room, this.settings.maxPeople);
        // Another tab of the same person may have made one while the media server answered
        const latest = this.latestByHost.get(host.identifier);
        if (latest && this.live(latest)) {
            await this.media.deleteRoom(call.room);
            return { code: latest.code, expiresAt: latest.expiresAt, created: false };
        }
        this.calls.set(call.code, call);
        this.latestByHost.set(host.identifier, call);
        if (latest) {
            this.calls.delete(latest.code);
            await this.endCall(latest);
        }
        return { code: call.code, expiresAt: call.expiresAt, created: true };
    }

    /** What the link says before anyone types anything: who invited, or that it no longer works. */
    link(code: string): MeetLinkView {
        const call = this.calls.get(code);
        if (!call) return { status: "ended" };
        if (!this.live(call)) return { status: "ended", hostName: call.host.name };
        return { status: "live", hostName: call.host.name };
    }

    /**
     * "Ask to join", and the same again when a page that already asked is opened once more: whoever was let in and
     * comes back is at the door again.
     */
    knock(code: string, name: string | undefined, secret: string | undefined): MeetKnockAnswer {
        const call = this.calls.get(code);
        if (!call || !this.live(call)) return { view: this.endedView(call) };
        const hostName = call.host.name;
        const typed = name === undefined ? "" : cleanGuestName(name, this.settings.maxNameLength);
        let guest = secret ? this.guestBySecret(call, secret) : undefined;

        if (guest) {
            if (guest.status === "removed") return { secret: guest.secret, view: this.endedView(call) };
            if (guest.status === "declined" && guest.declines >= this.settings.maxDeclines) {
                return { secret: guest.secret, view: { status: "declined", hostName, canAskAgain: false } };
            }
            if (guest.status !== "waiting") {
                if (this.waitingCount(call) >= this.settings.maxPeople) {
                    return { secret: guest.secret, view: { status: "full", hostName } };
                }
                if (guest.status === "in" || guest.status === "left") {
                    guest.returning = true;
                    this.cutOff(call, guest);
                }
                // The name is taken only on the way to the door: the host lets in the name they were shown
                if (typed) guest.name = typed;
                guest.status = "waiting";
                guest.askedAt = this.now();
            }
        } else {
            if (!typed) throw new MeetRefusedError("not_found");
            if (this.waitingCount(call) >= this.settings.maxPeople) return { view: { status: "full", hostName } };
            this.prune(call);
            guest = {
                id: shortId(),
                secret: secretId(),
                name: typed,
                status: "waiting",
                returning: false,
                declines: 0,
                admissions: 0,
                lastSeenAt: this.now(),
                askedAt: this.now(),
            };
            call.guests.set(guest.id, guest);
        }
        guest.lastSeenAt = this.now();
        return { secret: guest.secret, view: { status: "waiting", hostName, returning: guest.returning } };
    }

    /**
     * The guest's page asking how things stand (it asks every couple of seconds, which also says it is still there).
     * `epoch` is the media room it is connected to: a pass is only made when it needs one.
     */
    async guestState(code: string, secret: string, epoch: number | undefined): Promise<MeetGuestView> {
        const call = this.calls.get(code);
        if (!call || !this.live(call)) return this.endedView(call);
        const guest = this.guestBySecret(call, secret);
        const hostName = call.host.name;
        if (!guest || guest.status === "removed") return this.endedView(call);
        guest.lastSeenAt = this.now();
        switch (guest.status) {
            case "waiting":
                return { status: "waiting", hostName, returning: guest.returning };
            case "declined":
                return { status: "declined", hostName, canAskAgain: guest.declines < this.settings.maxDeclines };
            case "left":
                return { status: "left", hostName };
            case "in": {
                if (epoch === call.epoch) return { status: "in", hostName };
                const pass = await this.passFor(call, this.identityOf(guest), guest.name, {
                    role: "guest",
                    guestId: guest.id,
                });
                // They may have been removed, or the call ended, while the media server answered
                if (!this.live(call) || (guest.status as GuestStatus) !== "in") {
                    return this.guestState(code, secret, undefined);
                }
                return { status: "in", hostName, pass };
            }
        }
    }

    leave(code: string, secret: string): void {
        const call = this.calls.get(code);
        if (!call || !this.live(call)) return;
        const guest = this.guestBySecret(call, secret);
        if (!guest || (guest.status !== "in" && guest.status !== "waiting")) return;
        if (guest.status === "in") this.cutOff(call, guest);
        guest.status = "left";
    }

    /** The host's page asking how things stand, which also says the host is still there. */
    async hostState(code: string, hostIdentifier: string, epoch: number | undefined): Promise<MeetHostView> {
        const call = this.calls.get(code);
        if (!call || call.host.identifier !== hostIdentifier) throw new MeetRefusedError("not_found");
        if (!this.live(call)) return { status: "ended" };
        call.hostSeenAt = this.now();
        const pass =
            epoch === call.epoch
                ? undefined
                : await this.passFor(call, call.hostIdentity, call.host.name, { role: "host" });
        if (!this.live(call)) return { status: "ended" };
        const guests = [...call.guests.values()];
        return {
            status: "live",
            hostName: call.host.name,
            expiresAt: call.expiresAt,
            waiting: guests
                .filter((guest) => guest.status === "waiting" && this.now() - guest.lastSeenAt < WAITING_AWAY_MS)
                .sort((a, b) => a.askedAt - b.askedAt)
                .map(({ id, name }) => ({ id, name })),
            people: guests.filter((guest) => guest.status === "in").map(({ id, name }) => ({ id, name })),
            pass,
        };
    }

    async admit(code: string, hostIdentifier: string, guestId: string): Promise<void> {
        const { call, guest } = this.hostAndGuest(code, hostIdentifier, guestId);
        if (guest.status === "in") return;
        if (guest.status !== "waiting") throw new MeetRefusedError("not_found");
        const inside = [...call.guests.values()].filter((other) => other.status === "in").length;
        if (inside + 1 >= this.settings.maxPeople) throw new MeetRefusedError("full");
        guest.status = "in";
        guest.admissions += 1;
        guest.lastSeenAt = this.now();
        await this.media.createRoom(call.room, this.settings.maxPeople);
    }

    decline(code: string, hostIdentifier: string, guestId: string): void {
        const { guest } = this.hostAndGuest(code, hostIdentifier, guestId);
        if (guest.status !== "waiting") return;
        guest.status = "declined";
        guest.declines += 1;
    }

    /**
     * Takes someone out for good. They are cut off at once, and the call moves to a new media room: the pass they
     * still hold (the media server cannot take one back) only opens the old, closed one.
     */
    async remove(code: string, hostIdentifier: string, guestId: string): Promise<void> {
        const { call, guest } = this.hostAndGuest(code, hostIdentifier, guestId);
        const wasEverIn = guest.admissions > 0;
        const identity = this.identityOf(guest);
        guest.status = "removed";
        if (!wasEverIn) return;
        await this.moveRoom(call, identity);
    }

    async end(code: string, hostIdentifier: string): Promise<void> {
        const call = this.calls.get(code);
        if (!call || call.host.identifier !== hostIdentifier) throw new MeetRefusedError("not_found");
        await this.endCall(call);
    }

    /** Run every few seconds: stale links end, people who are gone are let go, and nobody uninvited stays. */
    async sweep(): Promise<void> {
        await Promise.all(
            [...this.calls.values()].map(async (call) => {
                if (call.ended) {
                    // Kept until then only so the link can still say whose call it was
                    if (this.now() >= call.expiresAt) {
                        this.calls.delete(call.code);
                        if (this.latestByHost.get(call.host.identifier) === call) {
                            this.latestByHost.delete(call.host.identifier);
                        }
                    }
                    return;
                }
                if (this.expired(call)) {
                    await this.endCall(call);
                    return;
                }
                const room = call.room;
                const identities = await this.quietly(() => this.media.listIdentities(room));
                if (call.ended || call.room !== room) return;
                const present = new Set(identities ?? []);
                if (present.has(call.hostIdentity)) call.hostSeenAt = this.now();
                if (this.now() - call.hostSeenAt > this.settings.hostAwayMs) {
                    await this.endCall(call);
                    return;
                }
                const allowed = new Set([call.hostIdentity]);
                for (const guest of call.guests.values()) {
                    if (guest.status !== "in") continue;
                    const identity = this.identityOf(guest);
                    if (present.has(identity)) guest.lastSeenAt = this.now();
                    if (this.now() - guest.lastSeenAt > GUEST_AWAY_MS) {
                        guest.status = "left";
                        continue;
                    }
                    allowed.add(identity);
                }
                const uninvited = [...present].filter((identity) => !allowed.has(identity));
                const back = uninvited.find((identity) => call.sweptOut.has(identity));
                if (back !== undefined) {
                    call.sweptOut.clear();
                    await this.moveRoom(call, back);
                    return;
                }
                for (const identity of uninvited) call.sweptOut.add(identity);
                await Promise.all(
                    uninvited.map((identity) => this.quietly(() => this.media.removeParticipant(room, identity)))
                );
            })
        );
    }

    private async endCall(call: Call): Promise<void> {
        if (call.ended) return;
        call.ended = true;
        call.guests.clear();
        await this.quietly(() => this.media.deleteRoom(call.room));
    }

    /**
     * Everyone who is in moves to a new media room and the old one is closed, so that a pass somebody still holds (the
     * media server cannot take one back) opens nothing. `identity` is the one being put out of it.
     */
    private async moveRoom(call: Call, identity: string): Promise<void> {
        const oldRoom = call.room;
        call.room = `meet_${secretId()}`;
        call.epoch += 1;
        await this.quietly(() => this.media.removeParticipant(oldRoom, identity));
        await this.quietly(() => this.media.createRoom(call.room, this.settings.maxPeople));
        await this.quietly(() => this.media.deleteRoom(oldRoom));
    }

    private live(call: Call): boolean {
        return !call.ended && !this.expired(call);
    }

    private expired(call: Call): boolean {
        return this.now() >= call.expiresAt;
    }

    private endedView(call: Call | undefined): MeetGuestView {
        return { status: "ended", hostName: call?.host.name };
    }

    private identityOf(guest: Guest): string {
        return `g_${guest.id}_${guest.admissions}`;
    }

    /** Someone let in stops being in: their connection is closed. */
    private cutOff(call: Call, guest: Guest): void {
        if (guest.admissions === 0) return;
        const room = call.room;
        const identity = this.identityOf(guest);
        this.quietly(() => this.media.removeParticipant(room, identity)).catch(() => undefined);
    }

    private guestBySecret(call: Call, secret: string): Guest | undefined {
        for (const guest of call.guests.values()) {
            if (guest.secret === secret) return guest;
        }
        return undefined;
    }

    private hostAndGuest(code: string, hostIdentifier: string, guestId: string): { call: Call; guest: Guest } {
        const call = this.calls.get(code);
        if (!call || call.host.identifier !== hostIdentifier || !this.live(call)) {
            throw new MeetRefusedError("not_found");
        }
        call.hostSeenAt = this.now();
        const guest = call.guests.get(guestId);
        if (!guest) throw new MeetRefusedError("not_found");
        return { call, guest };
    }

    private waitingCount(call: Call): number {
        let count = 0;
        for (const guest of call.guests.values()) {
            if (guest.status === "waiting" && this.now() - guest.lastSeenAt < WAITING_AWAY_MS) count += 1;
        }
        return count;
    }

    /** A forwarded link cannot fill the memory: old records of people who are not in are dropped. */
    private prune(call: Call): void {
        const limit = this.settings.maxPeople * 4;
        for (const guest of call.guests.values()) {
            if (call.guests.size < limit) return;
            const stale = guest.status === "waiting" && this.now() - guest.lastSeenAt >= WAITING_AWAY_MS;
            if (stale || guest.status === "left" || guest.status === "declined" || guest.status === "removed") {
                call.guests.delete(guest.id);
            }
        }
    }

    private async passFor(call: Call, identity: string, name: string, info: MeetParticipantInfo): Promise<MeetPass> {
        const epoch = call.epoch;
        const room = call.room;
        await this.media.createRoom(room, this.settings.maxPeople);
        return { ...(await this.media.pass(room, { identity, name, info })), epoch };
    }

    private async quietly<T>(step: () => Promise<T>): Promise<T | undefined> {
        try {
            return await step();
        } catch (error) {
            console.error("Meet: the media server did not answer as expected", error);
            return undefined;
        }
    }
}
