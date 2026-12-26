import type { SubMessage } from "@workadventure/messages";
import { SpaceUser } from "@workadventure/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventProcessor } from "../../src/pusher/models/EventProcessor";
import { asSeenBy, mayBeAllowed } from "../../src/pusher/models/RoomPrivacy";
import { RoomVerdicts } from "../../src/pusher/models/RoomVerdicts";
import type { Space } from "../../src/pusher/models/Space";
import {
    ASK_AGAIN_MAX_MS,
    ASK_AGAIN_MS,
    RULE_SETTLE_MS,
    SpaceToFrontDispatcher,
} from "../../src/pusher/models/SpaceToFrontDispatcher";
import type { Socket } from "../../src/pusher/services/SocketManager";

const FINANCE = "https://play.test/@/acme/hq/finance";
const LOBBY = "https://play.test/@/acme/hq/lobby";
// The shape the pusher gives: it stands for the room without naming it
const AMIRA = "3f2a9c41d07be5a8c1b2e4f6a9d0c7e1_12";

const amira = SpaceUser.fromPartial({
    spaceUserId: AMIRA,
    name: "Amira",
    playUri: FINANCE,
    roomName: "Finance",
    roomOpenTo: "admin,finance,u-owner",
});

function watcher(name: string, roomId: string, tags: string[]) {
    const received: SubMessage[] = [];
    const socket = {
        getUserData: () => ({
            spaceUserId: name,
            userUuid: `u-${name}`,
            roomId,
            tags,
            disconnecting: false,
            emitInBatch: (message: SubMessage) => received.push(message),
        }),
    } as unknown as Socket;
    /** The room as this watcher was last told it, or what else they were told. */
    const told = () =>
        received.map(({ message }) => {
            if (message?.$case === "addSpaceUserMessage") {
                const { playUri, roomName, roomOpenTo } = message.addSpaceUserMessage.user ?? {};
                return { add: { playUri, roomName, roomOpenTo } };
            }
            return message?.$case;
        });
    return { socket, told, received };
}

/** Orbit, by the door's rule: these viewers may be told. */
function orbit(...may: string[]) {
    const allowed = new Set(may);
    const lookup = vi.fn((viewerUuid: string) => Promise.resolve(allowed.has(viewerUuid)));
    const verdicts = new RoomVerdicts();
    verdicts.lookup = lookup;
    return { verdicts, allowed, lookup };
}

function dispatcherFor(sockets: Record<string, Socket>, verdicts: RoomVerdicts, localName = "allWorldUser") {
    const space = {
        name: `acme.${localName}`,
        localName,
        users: new Map(),
        _localConnectedUser: new Map(Object.entries(sockets)),
        _localWatchers: new Set(Object.keys(sockets)),
    } as unknown as Space;
    return new SpaceToFrontDispatcher(space, new EventProcessor(), verdicts);
}

const add = (user: SpaceUser) => ({
    message: { $case: "addSpaceUserMessage" as const, addSpaceUserMessage: { spaceName: "world", user } },
});

const newRule = (roomOpenTo: string) => ({
    message: {
        $case: "updateSpaceUserMessage" as const,
        updateSpaceUserMessage: {
            spaceName: "world",
            user: SpaceUser.fromPartial({ spaceUserId: AMIRA, roomOpenTo }),
            updateMask: ["roomOpenTo"],
        },
    },
});

/** Lets answers arrive, and the people of one telling be gathered. */
const settle = () => vi.advanceTimersByTimeAsync(RULE_SETTLE_MS + 10);

const shown = { add: { playUri: FINANCE, roomName: "Finance", roomOpenTo: undefined } };
const hidden = { add: { playUri: "", roomName: "Private room", roomOpenTo: undefined } };

describe("a room kept to chosen roles, in the world's people list", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("is named to those in it and to those Orbit said may be told", () => {
        const viewer = { roomId: LOBBY, tags: ["finance"], userUuid: "u-1" };
        expect(asSeenBy({ ...viewer, roomId: FINANCE }, amira)).toMatchObject({ playUri: FINANCE });
        expect(asSeenBy(viewer, amira, true)).toMatchObject({ playUri: FINANCE });
        expect(asSeenBy(viewer, amira)).toMatchObject({ playUri: "", roomName: "Private room" });
        expect(mayBeAllowed(viewer, amira)).toBe(true);
        expect(mayBeAllowed({ ...viewer, tags: ["member"] }, amira)).toBe(false);
        expect(mayBeAllowed({ ...viewer, tags: [], userUuid: "u-owner" }, amira)).toBe(true);
    });

    it("shows it once Orbit says yes, keeps it from whom Orbit says no, and never sends the rule", async () => {
        const holder = watcher("holder", LOBBY, ["finance"]);
        const member = watcher("member", LOBBY, ["member"]);
        const { verdicts, lookup } = orbit("u-holder");
        dispatcherFor({ holder: holder.socket, member: member.socket }, verdicts).handleMessage(add(amira));
        await settle();

        expect(holder.told()).toEqual([hidden, "removeSpaceUserMessage", shown]);
        expect(member.told()).toEqual([hidden]);
        expect(lookup).toHaveBeenCalledTimes(2);
    });

    it("shows it to somebody given a role since they connected, and takes it back with the role", async () => {
        const granted = watcher("granted", LOBBY, ["member"]);
        const { verdicts, allowed } = orbit("u-granted");
        const dispatcher = dispatcherFor({ granted: granted.socket }, verdicts);
        dispatcher.handleMessage(add(amira));
        await settle();
        expect(granted.told()).toEqual([hidden, "removeSpaceUserMessage", shown]);
        granted.received.length = 0;

        allowed.delete("u-granted");
        dispatcher.handleMessage(newRule("admin,finance"));
        expect(granted.told()).toEqual(["removeSpaceUserMessage", hidden]);
        await settle();
        expect(granted.told()).toEqual(["removeSpaceUserMessage", hidden]);
    });

    it("uses no earlier yes for somebody who arrives while the new rule is being gathered", async () => {
        const holder = watcher("holder", LOBBY, ["finance"]);
        const { verdicts, allowed } = orbit("u-holder");
        const dispatcher = dispatcherFor({ holder: holder.socket }, verdicts);
        dispatcher.handleMessage(add(amira));
        await settle();
        holder.received.length = 0;

        allowed.delete("u-holder");
        dispatcher.handleMessage(newRule("admin,finance"));
        dispatcher.handleMessage(add({ ...amira, spaceUserId: "3f2a9c41d07be5a8c1b2e4f6a9d0c7e1_14" }));
        expect(holder.told()).toEqual([hidden]);
    });

    it("never lets what waits to be sent pick up a rule given later", () => {
        const member = watcher("member", LOBBY, ["member"]);
        const dispatcher = dispatcherFor({ member: member.socket }, orbit().verdicts);
        dispatcher.handleMessage(add({ ...amira, roomOpenTo: undefined }));
        dispatcher.handleMessage(newRule("admin,finance"));

        expect(member.told()[0]).toEqual(shown);
    });

    it("passes on only what changed of a record the back sends whole", () => {
        const member = watcher("member", LOBBY, ["member"]);
        const dispatcher = dispatcherFor({ member: member.socket }, orbit().verdicts);
        dispatcher.handleMessage(add(amira));
        member.received.length = 0;
        dispatcher.handleMessage({
            message: {
                $case: "updateSpaceUserMessage",
                updateSpaceUserMessage: {
                    spaceName: "world",
                    user: SpaceUser.fromPartial({ ...amira, megaphoneState: true }),
                    updateMask: ["megaphoneState"],
                },
            },
        });

        expect(member.received).toHaveLength(1);
        expect(JSON.stringify(member.received)).not.toMatch(/finance/i);
    });

    it("keeps the address out of everything sent to somebody who may not go in", async () => {
        const member = watcher("member", LOBBY, ["member"]);
        const dispatcher = dispatcherFor({ member: member.socket }, orbit().verdicts);
        dispatcher.handleMessage({
            message: { $case: "initSpaceUsersMessage", initSpaceUsersMessage: { spaceName: "world", users: [amira] } },
        });
        await dispatcher.notifyMeInit(member.socket);
        await settle();

        const sent = JSON.stringify(member.received);
        expect(sent).toContain("Private room");
        expect(sent).toContain(AMIRA);
        expect(sent).not.toMatch(/finance/i);
    });

    it("moves somebody out of sight when the room is kept to roles, and back when it is opened", async () => {
        const holder = watcher("holder", LOBBY, ["finance"]);
        const member = watcher("member", LOBBY, ["member"]);
        const dispatcher = dispatcherFor({ holder: holder.socket, member: member.socket }, orbit("u-holder").verdicts);
        dispatcher.handleMessage(add({ ...amira, roomOpenTo: undefined }));
        member.received.length = 0;
        holder.received.length = 0;

        dispatcher.handleMessage(newRule("admin,finance"));
        await settle();
        expect(member.told()).toEqual(["removeSpaceUserMessage", hidden]);
        expect(holder.told()).toEqual(["removeSpaceUserMessage", shown]);

        member.received.length = 0;
        dispatcher.handleMessage(newRule(""));
        await settle();
        expect(member.told()).toEqual(["removeSpaceUserMessage", shown]);
    });

    it("stops naming it to somebody whose role was taken, though their tags still say they hold it", async () => {
        const holder = watcher("holder", LOBBY, ["finance"]);
        const { verdicts, allowed } = orbit("u-holder");
        const dispatcher = dispatcherFor({ holder: holder.socket }, verdicts);
        dispatcher.handleMessage(add(amira));
        await settle();
        holder.received.length = 0;

        allowed.delete("u-holder");
        dispatcher.handleMessage(newRule("admin,finance"));
        await settle();
        expect(holder.told()).toEqual(["removeSpaceUserMessage", hidden]);
    });

    it("does not use an answer asked before the rule was told again, nor name it when Orbit fails", async () => {
        const answers: ((may: boolean) => void)[] = [];
        const verdicts = new RoomVerdicts();
        verdicts.lookup = () =>
            new Promise<boolean>((resolve) => {
                answers.push(resolve);
            });
        const first = verdicts.ask("u-1", FINANCE);
        verdicts.forget(FINANCE);
        const second = verdicts.ask("u-1", FINANCE);
        answers[0](true);
        await settle();
        expect(verdicts.known("u-1", FINANCE)).toBeUndefined();
        answers[1](false);
        expect(await second).toBe(false);
        expect(await first).toBe(false);

        verdicts.lookup = () => Promise.reject(new Error("Orbit is down"));
        verdicts.forget(FINANCE);
        expect(await verdicts.ask("u-1", FINANCE)).toBeUndefined();
        expect(verdicts.known("u-1", FINANCE)).toBeUndefined();
    });

    it("never takes anybody off a call or a broadcast, which would read as leaving", async () => {
        const holder = watcher("holder", LOBBY, ["finance"]);
        const member = watcher("member", LOBBY, ["member"]);
        const { verdicts } = orbit("u-holder");
        const call = dispatcherFor({ holder: holder.socket, member: member.socket }, verdicts, "call_brick");
        call.handleMessage(add(amira));
        await settle();
        call.handleMessage(newRule("admin,finance"));
        await settle();

        expect(holder.told()).toEqual([hidden]);
        expect(member.told()).toEqual([hidden]);
    });

    it("asks once for each viewer when the rule is told for several people inside", async () => {
        const holder = watcher("holder", LOBBY, ["finance"]);
        const { verdicts, lookup } = orbit("u-holder");
        const dispatcher = dispatcherFor({ holder: holder.socket }, verdicts);
        const second = { ...amira, spaceUserId: "3f2a9c41d07be5a8c1b2e4f6a9d0c7e1_13" };
        dispatcher.handleMessage(add(amira));
        dispatcher.handleMessage(add(second));
        await settle();
        lookup.mockClear();

        dispatcher.handleMessage(newRule("admin,finance"));
        dispatcher.handleMessage({
            message: {
                $case: "updateSpaceUserMessage",
                updateSpaceUserMessage: {
                    spaceName: "world",
                    user: SpaceUser.fromPartial({ spaceUserId: second.spaceUserId, roomOpenTo: "admin,finance" }),
                    updateMask: ["roomOpenTo"],
                },
            },
        });
        await settle();

        expect(lookup).toHaveBeenCalledTimes(1);
    });

    it("asks again later when Orbit did not answer, and hides the name meanwhile", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const holder = watcher("holder", LOBBY, ["finance"]);
        const verdicts = new RoomVerdicts();
        // Hangs the first time, answers yes the next
        verdicts.lookup = vi
            .fn()
            .mockImplementationOnce(() => new Promise<boolean>(() => {}))
            .mockResolvedValue(true);
        dispatcherFor({ holder: holder.socket }, verdicts).handleMessage(add(amira));
        await vi.advanceTimersByTimeAsync(5000);
        expect(holder.told()).toEqual([hidden]);

        await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS);
        expect(holder.told()).toEqual([hidden, "removeSpaceUserMessage", shown]);
    });

    it.each([
        ["at once when the yes comes with somebody else of that room", true],
        ["at the next try when the yes was asked for elsewhere", false],
    ])("shows somebody Orbit failed to answer about %s", async (_name, someoneElse) => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const holder = watcher("holder", LOBBY, ["finance"]);
        const verdicts = new RoomVerdicts();
        verdicts.lookup = vi.fn().mockRejectedValueOnce(new Error("Orbit is down")).mockResolvedValue(true);
        const dispatcher = dispatcherFor({ holder: holder.socket }, verdicts);
        dispatcher.handleMessage(add(amira));
        await vi.advanceTimersByTimeAsync(0);
        expect(holder.told()).toEqual([hidden]);
        holder.received.length = 0;

        if (someoneElse) {
            dispatcher.handleMessage(add({ ...amira, spaceUserId: "3f2a9c41d07be5a8c1b2e4f6a9d0c7e1_15" }));
            await vi.advanceTimersByTimeAsync(0);
        } else {
            // An answer is kept for a short while: this one is still kept when the next try comes
            await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS - 1000);
            await verdicts.ask("u-holder", FINANCE);
            await vi.advanceTimersByTimeAsync(1000);
        }

        // One name for each of the people of that room this viewer can see
        const named = holder.told().filter((entry) => JSON.stringify(entry) === JSON.stringify(shown));
        expect(named).toHaveLength(someoneElse ? 2 : 1);
    });

    it("keeps a room private in a public world from everybody outside whom Orbit has not said yes to", async () => {
        const visitor = watcher("visitor", LOBBY, []);
        const member = watcher("member", LOBBY, ["member"]);
        const dispatcher = dispatcherFor(
            { visitor: visitor.socket, member: member.socket },
            orbit("u-member").verdicts
        );
        dispatcher.handleMessage(add({ ...amira, roomOpenTo: "*" }));
        await settle();

        expect(visitor.told()).toEqual([hidden]);
        expect(member.told()).toEqual([hidden, "removeSpaceUserMessage", shown]);
    });

    it("waits longer after each failure, asks once for everybody in the room, and goes on until Orbit answers", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const holder = watcher("holder", LOBBY, ["finance"]);
        const verdicts = new RoomVerdicts();
        const lookup = vi.fn(() => Promise.reject<boolean>(new Error("Orbit is down")));
        verdicts.lookup = lookup;
        const dispatcher = dispatcherFor({ holder: holder.socket }, verdicts);
        dispatcher.handleMessage(add(amira));
        dispatcher.handleMessage(add({ ...amira, spaceUserId: "3f2a9c41d07be5a8c1b2e4f6a9d0c7e1_15" }));
        await vi.advanceTimersByTimeAsync(0);
        expect(lookup).toHaveBeenCalledTimes(1);

        const waits = [1, 2, 4, 8, 16].map((times) => ASK_AGAIN_MS * times);
        const nextTry = async (tries: number): Promise<void> => {
            const wait = waits[tries] ?? ASK_AGAIN_MAX_MS;
            if (tries === waits.length + 2) return;
            await vi.advanceTimersByTimeAsync(Math.min(wait, ASK_AGAIN_MAX_MS) - 1);
            expect(lookup).toHaveBeenCalledTimes(tries + 1);
            await vi.advanceTimersByTimeAsync(1);
            expect(lookup).toHaveBeenCalledTimes(tries + 2);
            return nextTry(tries + 1);
        };
        await nextTry(0);

        lookup.mockResolvedValue(true);
        holder.received.length = 0;
        await vi.advanceTimersByTimeAsync(ASK_AGAIN_MAX_MS);
        expect(holder.told()).toEqual(["removeSpaceUserMessage", shown, "removeSpaceUserMessage", shown]);
    });
});
