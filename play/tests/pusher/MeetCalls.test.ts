import { beforeEach, describe, expect, it } from "vitest";
import type { MeetGuestView } from "@workadventure/shared-utils/src/Meet/meet";
import type { MeetMedia } from "../../src/pusher/services/Meet/MeetCalls";
import {
    GUEST_AWAY_MS,
    MeetCalls,
    MeetRefusedError,
    PASS_LIFETIME_MS,
    WAITING_AWAY_MS,
} from "../../src/pusher/services/Meet/MeetCalls";

/** A media server that behaves like LiveKit where it matters: a pass opens its own room only, and keeps working. */
class FakeMedia implements MeetMedia {
    rooms = new Map<string, Set<string>>();
    passes = new Map<string, { room: string; identity: string; name: string; info: unknown }>();
    down = false;
    deletesFail = false;

    createRoom(room: string): Promise<void> {
        if (!this.rooms.has(room)) this.rooms.set(room, new Set());
        return Promise.resolve();
    }
    deleteRoom(room: string): Promise<void> {
        if (this.deletesFail) return Promise.reject(new Error("the media server did not answer"));
        this.rooms.delete(room);
        return Promise.resolve();
    }
    listIdentities(room: string): Promise<string[] | undefined> {
        return Promise.resolve(this.down ? undefined : [...(this.rooms.get(room) ?? [])]);
    }
    removeParticipant(room: string, identity: string): Promise<void> {
        this.rooms.get(room)?.delete(identity);
        return Promise.resolve();
    }
    listRooms(names?: string[]): Promise<string[]> {
        if (this.down) return Promise.reject(new Error("the media server did not answer"));
        return Promise.resolve([...this.rooms.keys()].filter((room) => !names || names.includes(room)));
    }
    pass(room: string, participant: { identity: string; name: string; info: unknown }) {
        const token = `token${this.passes.size + 1}`;
        this.passes.set(token, { room, ...participant } as never);
        return Promise.resolve({ url: "ws://media", token });
    }
    /** What a browser does with a pass, honest or not: a room that was closed is made again, empty. */
    connect(token: string): string {
        const pass = this.passes.get(token);
        if (!pass) throw new Error("no such pass");
        const room = this.rooms.get(pass.room) ?? new Set<string>();
        room.add(pass.identity);
        this.rooms.set(pass.room, room);
        return pass.room;
    }
}

const HOST = { identifier: "omar@example.com", name: "Omar" };
const settings = {
    lifetimeMs: 24 * 3600_000,
    maxPeople: 4,
    hostAwayMs: 600_000,
    maxNameLength: 32,
    maxDeclines: 2,
    maxWaitingPerIp: 2,
    knocksPerMinutePerIp: 5,
    knocksPerMinutePerLink: 12,
};

let media: FakeMedia;
let now: number;
let calls: MeetCalls;

beforeEach(() => {
    media = new FakeMedia();
    now = 1_000_000;
    calls = new MeetCalls(media, settings, () => now);
});

async function host(code: string, epoch?: number) {
    const view = await calls.hostState(code, HOST.identifier, epoch);
    if (view.status !== "live") throw new Error("the call ended");
    return view;
}

async function ask(code: string, name: string) {
    const answer = calls.knock(code, name, undefined);
    const waiting = (await host(code)).waiting;
    return { secret: answer.secret!, id: waiting[waiting.length - 1].id, view: answer.view };
}

function passOf(view: MeetGuestView): string {
    if (view.status !== "in" || !view.pass) throw new Error(`no pass: ${view.status}`);
    return view.pass.token;
}

/** Lets the media server calls nobody waited for finish. */
const settled = () =>
    new Promise<void>((resolve) => {
        setImmediate(resolve);
    });

/** The room a guest who is in is now given a pass for. */
async function roomOf(code: string, secret: string) {
    return media.passes.get(passOf(await calls.guestState(code, secret, undefined)))!.room;
}

async function letIn(code: string, name: string) {
    const guest = await ask(code, name);
    await calls.admit(code, HOST.identifier, guest.id);
    const view = await calls.guestState(code, guest.secret, undefined);
    const token = passOf(view);
    const room = media.connect(token);
    return { ...guest, token, room };
}

describe("MeetCalls", () => {
    it("gives one unguessable link per host until the call ends", async () => {
        const first = await calls.create(HOST);
        const again = await calls.create(HOST);
        expect(first.code).toMatch(/^[A-Za-z0-9_-]{22}$/);
        expect(again).toMatchObject({ code: first.code, created: false });
        expect(calls.link(first.code)).toEqual({ status: "live", hostName: "Omar" });

        await calls.end(first.code, HOST.identifier);
        expect((await calls.create(HOST)).code).not.toBe(first.code);
    });

    it("gives nobody a pass before the host lets them in", async () => {
        const { code } = await calls.create(HOST);
        const sara = await ask(code, "Sara");

        expect(sara.view).toEqual({ status: "waiting", hostName: "Omar", returning: false });
        expect(await calls.guestState(code, sara.secret, undefined)).toEqual(sara.view);
        expect(media.passes.size).toBe(1); // the host's own, from reading the door

        await calls.admit(code, HOST.identifier, sara.id);
        const view = await calls.guestState(code, sara.secret, undefined);
        const pass = media.passes.get(passOf(view))!;
        expect(pass.name).toBe("Sara");
        expect(pass.info).toEqual({ role: "guest", guestId: sara.id });
        // A connected guest is not handed pass after pass
        expect(await calls.guestState(code, sara.secret, 1)).toEqual({ status: "in", hostName: "Omar" });
    });

    it("lets only the host of the call decide, and only about that call", async () => {
        const { code } = await calls.create(HOST);
        const sara = await ask(code, "Sara");
        const other = "mallory@example.com";

        await expect(calls.admit(code, other, sara.id)).rejects.toThrow(MeetRefusedError);
        await expect(calls.remove(code, other, sara.id)).rejects.toThrow(MeetRefusedError);
        await expect(calls.end(code, other)).rejects.toThrow(MeetRefusedError);
        await expect(calls.hostState(code, other, undefined)).rejects.toThrow(MeetRefusedError);
        expect(() => calls.decline(code, other, sara.id)).toThrow(MeetRefusedError);
        // Another host's own call does not reach into this one
        const theirs = await calls.create({ identifier: other, name: "Mallory" });
        await expect(calls.admit(theirs.code, other, sara.id)).rejects.toThrow(MeetRefusedError);
        expect((await calls.guestState(code, sara.secret, undefined)).status).toBe("waiting");
    });

    it("does not take a secret from one call in another, or a made-up one", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");
        const theirs = await calls.create({ identifier: "lina@example.com", name: "Lina" });

        expect((await calls.guestState(theirs.code, sara.secret, undefined)).status).toBe("ended");
        expect((await calls.guestState(code, "made-up", undefined)).status).toBe("ended");
        expect((await calls.guestState("made-up", sara.secret, undefined)).status).toBe("ended");
    });

    it("removes a person for good: their pass opens an empty room, and they are told the call ended", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");
        const lina = await letIn(code, "Lina");

        await calls.remove(code, HOST.identifier, sara.id);

        expect(await calls.guestState(code, sara.secret, undefined)).toEqual({ status: "ended", hostName: "Omar" });
        expect(calls.knock(code, undefined, sara.secret).view.status).toBe("ended");
        // Everyone else moves to a new room
        const hostView = await host(code, 1);
        const linaView = await calls.guestState(code, lina.secret, 1);
        const newRoom = media.passes.get(passOf(linaView))!.room;
        expect(newRoom).not.toBe(sara.room);
        expect(media.passes.get(hostView.pass!.token)!.room).toBe(newRoom);
        // The old pass still works with the media server, and leads to a room with nobody in it
        const reached = media.connect(sara.token);
        expect(reached).toBe(sara.room);
        expect([...media.rooms.get(reached)!]).toHaveLength(1);
        expect(media.rooms.get(newRoom)!.has(media.passes.get(sara.token)!.identity)).toBe(false);
    });

    it("moves the call when someone leaves: their pass opens a room with nobody in it", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");
        const lina = await letIn(code, "Lina");

        await calls.leave(code, sara.secret);
        expect((await calls.guestState(code, sara.secret, undefined)).status).toBe("left");
        const newRoom = await roomOf(code, lina.secret);
        expect(newRoom).not.toBe(sara.room);
        expect(media.rooms.has(sara.room)).toBe(false);
        // Before any sweep has run
        expect(media.connect(sara.token)).toBe(sara.room);
        expect(media.rooms.get(sara.room)!.size).toBe(1);
        await calls.sweep();
        expect(media.rooms.has(sara.room)).toBe(false);

        expect(calls.knock(code, undefined, sara.secret).view).toEqual({
            status: "waiting",
            hostName: "Omar",
            returning: true,
        });
        await calls.admit(code, HOST.identifier, sara.id);
        const next = media.passes.get(passOf(await calls.guestState(code, sara.secret, undefined)))!;
        // A new seat: the old pass is still nobody
        expect(next.identity).not.toBe(media.passes.get(sara.token)!.identity);
    });

    it("treats opening the link again as coming back, not as still being in", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");

        expect(calls.knock(code, undefined, sara.secret).view).toMatchObject({ status: "waiting", returning: true });
        await settled();
        expect(media.rooms.has(sara.room)).toBe(false);
    });

    it("lets go of a guest who dropped out, but not of one whose connection only blinked", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");

        media.rooms.get(sara.room)!.clear();
        now += GUEST_AWAY_MS - 1000;
        await calls.sweep();
        expect((await calls.guestState(code, sara.secret, 1)).status).toBe("in");

        now += GUEST_AWAY_MS + 1000;
        await host(code, 1);
        await calls.sweep();
        expect((await calls.guestState(code, sara.secret, undefined)).status).toBe("left");
        // The call moved on: the host is handed a pass to its new room
        expect((await host(code, 1)).pass).toMatchObject({ epoch: 2 });
        expect(media.rooms.has(sara.room)).toBe(false);
    });

    it("keeps a guest who is in the media room even if their page is asleep", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");

        now += GUEST_AWAY_MS * 3;
        await host(code, 1);
        await calls.sweep();
        expect((await host(code, 1)).people).toEqual([{ id: sara.id, name: "Sara" }]);
    });

    it("lets the host in on the name they were shown", async () => {
        const { code } = await calls.create(HOST);
        const sara = await ask(code, "Sara");
        calls.knock(code, "Someone else", sara.secret);
        expect((await host(code)).waiting).toEqual([{ id: sara.id, name: "Sara" }]);
    });

    it("remembers only a host's latest call", async () => {
        const first = await calls.create(HOST);
        await calls.end(first.code, HOST.identifier);
        expect(calls.link(first.code)).toEqual({ status: "ended", hostName: "Omar" });
        await calls.create(HOST);
        expect(calls.link(first.code)).toEqual({ status: "ended" });
    });

    it("moves the call the first time it sees anyone it did not let in", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");
        media.rooms.get(sara.room)!.add("stranger");

        await calls.sweep();
        expect(media.rooms.has(sara.room)).toBe(false);
        expect(await roomOf(code, sara.secret)).not.toBe(sara.room);
    });

    it("stops the link when the host ends the call", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");

        await calls.end(code, HOST.identifier);
        expect(media.rooms.has(sara.room)).toBe(false);
        expect(calls.link(code)).toEqual({ status: "ended", hostName: "Omar" });
        expect(calls.knock(code, "New", undefined)).toEqual({ view: { status: "ended", hostName: "Omar" } });
        expect((await calls.guestState(code, sara.secret, undefined)).status).toBe("ended");
        await expect(calls.admit(code, HOST.identifier, sara.id)).rejects.toThrow(MeetRefusedError);
    });

    it("stops the link at the end of its lifetime, then forgets it", async () => {
        const { code } = await calls.create(HOST);
        now += settings.lifetimeMs;
        expect(calls.link(code).status).toBe("ended");
        await calls.sweep();
        await calls.sweep();
        expect(calls.link(code)).toEqual({ status: "ended" });
    });

    it("stops the link when the host has gone", async () => {
        const { code } = await calls.create(HOST);
        now += settings.hostAwayMs - 1000;
        await calls.sweep();
        expect(calls.link(code).status).toBe("live");

        now += 2000;
        await calls.sweep();
        expect(calls.link(code).status).toBe("ended");
    });

    it("does not call the host gone while they are in the media room", async () => {
        const { code } = await calls.create(HOST);
        media.connect((await host(code)).pass!.token);
        now += settings.hostAwayMs * 2;
        await calls.sweep();
        expect(calls.link(code).status).toBe("live");
    });

    it("does not let anyone go on the word of a media server it cannot reach", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");
        media.down = true;
        await calls.guestState(code, sara.secret, 1);
        await calls.sweep();
        expect((await calls.guestState(code, sara.secret, 1)).status).toBe("in");
    });

    it("shows the host only who is at the door now", async () => {
        const { code } = await calls.create(HOST);
        const sara = await ask(code, "Sara");
        now += WAITING_AWAY_MS;
        expect((await host(code)).waiting).toEqual([]);
        await calls.guestState(code, sara.secret, undefined);
        expect((await host(code)).waiting).toEqual([{ id: sara.id, name: "Sara" }]);
    });

    it("lets a browser ask once more after Not now, and no further", async () => {
        const { code } = await calls.create(HOST);
        const sara = await ask(code, "Sara");

        calls.decline(code, HOST.identifier, sara.id);
        expect(await calls.guestState(code, sara.secret, undefined)).toMatchObject({
            status: "declined",
            canAskAgain: true,
        });
        expect(calls.knock(code, undefined, sara.secret).view.status).toBe("waiting");
        calls.decline(code, HOST.identifier, sara.id);
        expect(calls.knock(code, undefined, sara.secret).view).toEqual({
            status: "declined",
            hostName: "Omar",
            canAskAgain: false,
        });
        await expect(calls.admit(code, HOST.identifier, sara.id)).rejects.toThrow(MeetRefusedError);
    });

    it("holds no more people than the setting, in the call or at its door", async () => {
        const { code } = await calls.create(HOST);
        await letIn(code, "A");
        await letIn(code, "B");
        await letIn(code, "C");
        const fourth = await ask(code, "D");
        await expect(calls.admit(code, HOST.identifier, fourth.id)).rejects.toMatchObject({ reason: "full" });

        for (const name of ["E", "F", "G"]) calls.knock(code, name, undefined);
        expect(calls.knock(code, "H", undefined)).toEqual({ view: { status: "full", hostName: "Omar" } });
    });

    it("cleans the name a guest types", async () => {
        const { code } = await calls.create(HOST);
        await ask(code, "  Sa\u202Era\n\n  <b>  " + "x".repeat(80));
        const [waiting] = (await host(code)).waiting;
        expect(waiting.name).toHaveLength(32);
        expect(waiting.name.startsWith("Sa ra <b> x")).toBe(true);
        expect(() => calls.knock(code, "\u200F\u0007 ", undefined)).toThrow(MeetRefusedError);
    });

    it("closes a room again each time it comes back, until no pass to it can still work", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");
        await calls.end(code, HOST.identifier);

        // Each visit is given a fresh pass by the media server, so the wait starts again
        const visit = async () => {
            now += PASS_LIFETIME_MS - 1000;
            media.connect(sara.token);
            await calls.sweep();
            expect(media.rooms.has(sara.room)).toBe(false);
        };
        await visit();
        await visit();
        await visit();
        now += PASS_LIFETIME_MS;
        await calls.sweep();
        // Forgotten: nothing is asked about it any more
        media.connect(sara.token);
        await calls.sweep();
        expect(media.rooms.has(sara.room)).toBe(true);
    });

    it("tries a delete again when it failed", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");
        media.deletesFail = true;
        await calls.end(code, HOST.identifier);
        await calls.sweep();
        expect(media.rooms.has(sara.room)).toBe(true);

        media.deletesFail = false;
        await calls.sweep();
        expect(media.rooms.has(sara.room)).toBe(false);
    });

    it("closes, once after a start, the rooms this deployment left behind and no others", async () => {
        const before = new MeetCalls(media, { ...settings, deployment: "here" }, () => now);
        const { code } = await before.create(HOST);
        const [left] = [...media.rooms.keys()];
        await media.createRoom("meet_elsewhere_abc");
        await media.createRoom("a-meeting-room");

        const after = new MeetCalls(media, { ...settings, deployment: "here" }, () => now);
        media.down = true;
        await after.sweep();
        expect(media.rooms.has(left)).toBe(true);
        media.down = false;
        const fresh = await after.create(HOST);
        await after.sweep();
        expect(fresh.code).not.toBe(code);
        expect(media.rooms.has(left)).toBe(false);
        expect(media.rooms.size).toBe(3); // the new call's, and the two that are not ours

        await media.createRoom(left);
        await after.sweep();
        expect(media.rooms.has(left)).toBe(true);
    });

    it("limits how often one address may ask, and how often one link may be asked", async () => {
        const { code } = await calls.create(HOST);
        for (let i = 0; i < 5; i += 1) calls.knock(code, "Sara", undefined, "1.1.1.1");
        expect(() => calls.knock(code, "Sara", undefined, "1.1.1.1")).toThrow(
            expect.objectContaining({ reason: "too_many" })
        );
        for (let i = 0; i < 5; i += 1) calls.knock(code, "Lina", undefined, "2.2.2.2");
        calls.knock(code, "Noor", undefined, "3.3.3.3");
        calls.knock(code, "Noor", undefined, "3.3.3.3");
        // Twelve asked of this link: the thirteenth is refused, from anywhere
        expect(() => calls.knock(code, "Ali", undefined, "4.4.4.4")).toThrow(MeetRefusedError);
        now += 120_000;
        expect(() => calls.knock(code, "Ali", undefined, "1.1.1.1")).not.toThrow();
    });

    it("gives one address only so many places at the door, also to pages that went quiet and came back", async () => {
        const { code } = await calls.create(HOST);
        const first = calls.knock(code, "A", undefined, "1.1.1.1").secret!;
        calls.knock(code, "B", undefined, "1.1.1.1");
        expect(calls.knock(code, "C", undefined, "1.1.1.1").view.status).toBe("full");
        expect(calls.knock(code, "D", undefined, "2.2.2.2").view.status).toBe("waiting");

        now += WAITING_AWAY_MS;
        calls.knock(code, "E", undefined, "1.1.1.1");
        calls.knock(code, "F", undefined, "1.1.1.1");
        expect((await calls.guestState(code, first, undefined, "1.1.1.1")).status).toBe("full");
        expect((await host(code)).waiting.map((guest) => guest.name)).toEqual(["E", "F"]);
    });

    it("says Not now to everyone who is waiting, and to nobody who is in", async () => {
        const { code } = await calls.create(HOST);
        const sara = await letIn(code, "Sara");
        const lina = await ask(code, "Lina");
        const noor = await ask(code, "Noor");

        expect(() => calls.declineAll(code, "mallory@example.com")).toThrow(MeetRefusedError);
        calls.declineAll(code, HOST.identifier);
        expect((await calls.guestState(code, lina.secret, undefined)).status).toBe("declined");
        expect((await calls.guestState(code, noor.secret, undefined)).status).toBe("declined");
        expect((await calls.guestState(code, sara.secret, 1)).status).toBe("in");
    });
});
