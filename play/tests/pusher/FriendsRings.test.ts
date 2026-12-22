import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FriendsUpdateMessage } from "@workadventure/messages";
import { AvailabilityStatus } from "@workadventure/messages";
import type { RingsSocket } from "../../src/pusher/services/FriendsRings";
import { FriendsRings } from "../../src/pusher/services/FriendsRings";
import type { FriendPlace, OrbitFriendRelationship, RingReach } from "../../src/pusher/services/FriendsService";
import { FriendsError } from "../../src/pusher/services/FriendsService";

vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_URL: undefined, ADMIN_API_TOKEN: undefined }));

type FakeSocketData = ReturnType<RingsSocket["getUserData"]>;

class FakeSocket implements RingsSocket {
    public readonly data: FakeSocketData;
    constructor(
        userUuid: string,
        roomId: string,
        name = userUuid,
        options: { isLogged?: boolean; world?: string } = {}
    ) {
        this.data = {
            userUuid,
            isLogged: options.isLogged ?? true,
            name,
            roomId,
            roomName: " Lobby room ",
            disconnecting: false,
            world: options.world ?? "",
        };
    }
    getUserData(): FakeSocketData {
        return this.data;
    }
}

const ROOM_A = "https://play.test/@/acme/office/lobby";
const ROOM_B = "https://play.test/@/acme/office/garden";
const PLACES: Record<string, FriendPlace> = {
    [ROOM_A]: { universe: "Acme", world: "Office", room: "Lobby" },
};

function friends(ringFrom = "friends"): OrbitFriendRelationship {
    return { relationship: "friends", target: { ringFrom, friendsSeeLocation: true } };
}

function setup() {
    const sent: { socket: FakeSocket; message: FriendsUpdateMessage }[] = [];
    const sockets = new Map<string, FakeSocket[]>();
    const statuses = new Map<string, AvailabilityStatus>();
    const getRelationship = vi.fn((_userUuid: string, _targetUuid: string) => Promise.resolve(friends()));
    const getSettings = vi.fn((_userUuid: string) => Promise.resolve({ ringFrom: "friends_and_members" }));
    const lookupPlace = vi.fn((playUri: string) =>
        Promise.resolve<FriendPlace | null | undefined>(PLACES[playUri] ?? null)
    );
    const getRingReach = vi.fn((_callerUuid: string, _playUris: string[]) => Promise.resolve<RingReach>("ok"));
    let nextId = 0;
    const rings = new FriendsRings<FakeSocket>({
        send: (socket, message) => sent.push({ socket, message }),
        socketsOf: (userUuid) => sockets.get(userUuid) ?? [],
        statusOf: (userUuid) => statuses.get(userUuid) ?? AvailabilityStatus.ONLINE,
        getRelationship,
        getSettings,
        lookupPlace,
        getRingReach,
        newId: () => `ring-${++nextId}`,
    });
    const connect = (
        userUuid: string,
        roomId: string,
        options: { isLogged?: boolean; world?: string } = {}
    ): FakeSocket => {
        const socket = new FakeSocket(userUuid, roomId, userUuid === "alice" ? "Alice" : userUuid, options);
        sockets.set(userUuid, [...(sockets.get(userUuid) ?? []), socket]);
        return socket;
    };
    // What cleanupSocket does: the socket is disconnecting and no longer a session, then the rings hear of it.
    const close = (socket: FakeSocket): void => {
        socket.data.disconnecting = true;
        const userUuid = socket.data.userUuid;
        sockets.set(
            userUuid,
            (sockets.get(userUuid) ?? []).filter((other) => other !== socket)
        );
        rings.closed(socket);
    };
    const updatesTo = (socket: FakeSocket) =>
        sent.filter((entry) => entry.socket === socket).map((entry) => entry.message.update);
    return {
        rings,
        sent,
        sockets,
        statuses,
        getRelationship,
        getSettings,
        lookupPlace,
        getRingReach,
        connect,
        close,
        updatesTo,
    };
}

describe("FriendsRings", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("rings every tab of the friend with where the caller is", async () => {
        const { rings, connect, updatesTo, getRelationship } = setup();
        const alice = connect("alice", ROOM_A);
        const bob1 = connect("bob", ROOM_B);
        const bob2 = connect("bob", ROOM_B);

        await expect(rings.ring(alice, "bob")).resolves.toEqual({
            outcome: "ringing",
            ringId: "ring-1",
            retryAfterSeconds: 0,
        });
        expect(getRelationship).toHaveBeenCalledWith("alice", "bob");
        for (const bob of [bob1, bob2]) {
            expect(updatesTo(bob)).toEqual([
                {
                    $case: "ringIncoming",
                    ringIncoming: {
                        ringId: "ring-1",
                        fromUuid: "alice",
                        fromName: "Alice",
                        playUri: ROOM_A,
                        roomName: "Lobby",
                        worldName: "Office",
                        universeName: "Acme",
                        expiresInMs: 30000,
                        sameRoom: false,
                    },
                },
            ]);
        }
        expect(updatesTo(alice)).toEqual([]);
    });

    it("falls back to the socket's room name when the room is unknown", async () => {
        const { rings, connect, updatesTo } = setup();
        const alice = connect("alice", ROOM_B);
        const bob = connect("bob", ROOM_A);
        await rings.ring(alice, "bob");
        expect(updatesTo(bob)[0]).toMatchObject({
            ringIncoming: { playUri: ROOM_B, roomName: "Lobby room", worldName: "", universeName: "" },
        });
    });

    it("refuses to ring yourself, a non-friend, or a friend who takes no rings", async () => {
        const { rings, connect, getRelationship } = setup();
        const alice = connect("alice", ROOM_A);
        connect("bob", ROOM_B);

        expect((await rings.ring(alice, "alice")).outcome).toBe("not_allowed");
        expect(getRelationship).not.toHaveBeenCalled();

        // Each of these players stands with Alice as their name says.
        const strangers = ["none", "request_sent", "request_received", "blocked_by_me", "blocked_by_them"];
        getRelationship.mockImplementation((_userUuid, targetUuid) =>
            Promise.resolve({ ...friends(), relationship: targetUuid })
        );
        const answers = await Promise.all(strangers.map((stranger) => rings.ring(alice, stranger)));
        expect(answers.map((answer) => answer.outcome)).toEqual(strangers.map(() => "not_friends"));

        getRelationship.mockResolvedValueOnce(friends("nobody"));
        expect((await rings.ring(alice, "bob")).outcome).toBe("not_allowed");

        getRelationship.mockResolvedValueOnce(friends("friends_and_members"));
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
    });

    describe("who an invite reaches", () => {
        const none = (extra: Partial<OrbitFriendRelationship> = {}, ringFrom = "friends_and_members") => ({
            relationship: "none",
            target: { ringFrom, friendsSeeLocation: true },
            ...extra,
        });

        it("lets a guest invite a guest in the same world, with no call to Orbit", async () => {
            const { rings, connect, getRelationship, getSettings } = setup();
            const alice = connect("alice", ROOM_A, { isLogged: false, world: "acme/office" });
            connect("bob", ROOM_B, { isLogged: false, world: "acme/office" });
            expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
            expect(getRelationship).not.toHaveBeenCalled();
            expect(getSettings).not.toHaveBeenCalled();
        });

        it("refuses a guest, or a guest's target, in another world", async () => {
            const { rings, connect } = setup();
            const alice = connect("alice", ROOM_A, { isLogged: false, world: "acme/office" });
            connect("bob", ROOM_B, { world: "other/world" });
            connect("gus", ROOM_B, { isLogged: false, world: "other/world" });
            expect((await rings.ring(alice, "bob")).outcome).toBe("not_friends");
            expect((await rings.ring(alice, "gus")).outcome).toBe("not_friends");
            const bobCaller = connect("bobby", ROOM_B, { world: "other/world" });
            expect((await rings.ring(bobCaller, "alice")).outcome).toBe("not_friends");
        });

        it("lets a guest invite a signed-in player in the same world, as the player allows", async () => {
            const { rings, connect, getSettings } = setup();
            const alice = connect("alice", ROOM_A, { isLogged: false, world: "acme/office" });
            connect("bob", ROOM_B, { world: "acme/office" });
            expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
            expect(getSettings).toHaveBeenCalledWith("bob");

            const { rings: strict, connect: connectStrict, getSettings: strictSettings } = setup();
            const guest = connectStrict("alice", ROOM_A, { isLogged: false, world: "acme/office" });
            connectStrict("bob", ROOM_B, { world: "acme/office" });
            strictSettings.mockResolvedValueOnce({ ringFrom: "friends" });
            expect((await strict.ring(guest, "bob")).outcome).toBe("not_friends");
            strictSettings.mockResolvedValueOnce({ ringFrom: "nobody" });
            expect((await strict.ring(guest, "bob")).outcome).toBe("not_allowed");
        });

        it("lets signed-in players in the same world invite each other without being friends", async () => {
            const { rings, connect, getRelationship } = setup();
            const alice = connect("alice", ROOM_A, { world: "acme/office" });
            connect("bob", ROOM_B, { world: "acme/office" });
            getRelationship.mockResolvedValueOnce(none());
            expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
        });

        it("lets members of a world they both belong to invite across worlds, and refuses strangers", async () => {
            const { rings, connect, getRelationship } = setup();
            const alice = connect("alice", ROOM_A, { world: "acme/office" });
            connect("bob", ROOM_B, { world: "other/world" });
            getRelationship.mockResolvedValueOnce(none({ sharedWorld: true }));
            expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");

            const second = setup();
            const caller = second.connect("alice", ROOM_A, { world: "acme/office" });
            second.connect("bob", ROOM_B, { world: "other/world" });
            second.getRelationship.mockResolvedValueOnce(none({ sharedWorld: false }));
            expect((await second.rings.ring(caller, "bob")).outcome).toBe("not_friends");
        });

        it("keeps Friends only strict, even in the same world", async () => {
            const { rings, connect, getRelationship } = setup();
            const alice = connect("alice", ROOM_A, { world: "acme/office" });
            connect("bob", ROOM_B, { world: "acme/office" });
            getRelationship.mockResolvedValueOnce(none({}, "friends"));
            expect((await rings.ring(alice, "bob")).outcome).toBe("not_friends");
            getRelationship.mockResolvedValueOnce(friends("friends"));
            expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
        });

        it("refuses everyone when the player takes no invites, same world or not", async () => {
            const { rings, connect, getRelationship } = setup();
            const alice = connect("alice", ROOM_A, { world: "acme/office" });
            connect("bob", ROOM_B, { world: "acme/office" });
            getRelationship.mockResolvedValueOnce(friends("nobody"));
            expect((await rings.ring(alice, "bob")).outcome).toBe("not_allowed");
            getRelationship.mockResolvedValueOnce(none({}, "nobody"));
            expect((await rings.ring(alice, "bob")).outcome).toBe("not_allowed");
        });

        it("never reaches someone who blocked the caller, nor someone the caller blocked, even in the same world", async () => {
            const { rings, connect, getRelationship } = setup();
            const alice = connect("alice", ROOM_A, { world: "acme/office" });
            connect("bob", ROOM_B, { world: "acme/office" });
            getRelationship.mockResolvedValueOnce(none({ relationship: "blocked_by_them" }));
            expect((await rings.ring(alice, "bob")).outcome).toBe("not_friends");
            getRelationship.mockResolvedValueOnce(none({ relationship: "blocked_by_me" }));
            expect((await rings.ring(alice, "bob")).outcome).toBe("not_friends");
        });

        it("declines an invite to a signed-in player when Orbit cannot say what they allow, same world or not", async () => {
            const { rings, connect, getRelationship, getSettings } = setup();
            const alice = connect("alice", ROOM_A, { world: "acme/office" });
            connect("bob", ROOM_B, { world: "acme/office" });
            connect("carol", ROOM_B, { world: "other/world" });
            getRelationship.mockRejectedValue(new FriendsError("friends_error", 502));
            await expect(rings.ring(alice, "bob")).rejects.toMatchObject({ code: "friends_error" });
            await expect(rings.ring(alice, "carol")).rejects.toMatchObject({ code: "friends_error" });

            // A guest asking for a signed-in player's setting is declined the same way.
            const guest = connect("gus", ROOM_A, { isLogged: false, world: "acme/office" });
            getSettings.mockRejectedValue(new FriendsError("friends_error", 502));
            await expect(rings.ring(guest, "bob")).rejects.toMatchObject({ code: "friends_error" });
        });

        it("keeps guest invites working without Orbit: nobody has an account or a stored setting to check", async () => {
            const { rings, connect, getRelationship, getSettings } = setup();
            const alice = connect("alice", ROOM_A, { world: "acme/office" });
            const guest = connect("gus", ROOM_A, { isLogged: false, world: "acme/office" });
            connect("hana", ROOM_B, { isLogged: false, world: "acme/office" });
            connect("ivan", ROOM_B, { isLogged: false, world: "acme/office" });
            getRelationship.mockRejectedValue(new FriendsError("friends_error", 502));
            getSettings.mockRejectedValue(new FriendsError("friends_error", 502));
            // Guest to guest, and signed in to guest.
            expect((await rings.ring(guest, "hana")).outcome).toBe("ringing");
            expect((await rings.ring(alice, "ivan")).outcome).toBe("ringing");
            expect(getRelationship).not.toHaveBeenCalled();
            expect(getSettings).not.toHaveBeenCalled();
        });

        it("says offline to a guest who invites someone who just left", async () => {
            const { rings, connect } = setup();
            const alice = connect("alice", ROOM_A, { isLogged: false, world: "acme/office" });
            expect((await rings.ring(alice, "gone")).outcome).toBe("offline");
        });

        it("tells a guest caller once the person they invited walked into their room", async () => {
            const { rings, connect, updatesTo } = setup();
            const alice = connect("alice", ROOM_A, { isLogged: false, world: "acme/office" });
            const bob = connect("bob", ROOM_B, { isLogged: false, world: "acme/office" });
            await rings.ring(alice, "bob");
            rings.reply(bob, "ring-1", "accept");
            const bobInRoomA = connect("bob", ROOM_A, { isLogged: false, world: "acme/office" });
            rings.joined(bobInRoomA);
            expect(updatesTo(alice)).toContainEqual({
                $case: "ringResult",
                ringResult: { ringId: "ring-1", targetUuid: "bob", result: "arrived" },
            });
        });
    });

    it("lets Orbit's refusals through", async () => {
        const { rings, connect, getRelationship } = setup();
        const alice = connect("alice", ROOM_A);
        connect("ghost", ROOM_B);
        getRelationship.mockRejectedValueOnce(new FriendsError("player_not_found", 404));
        await expect(rings.ring(alice, "ghost")).rejects.toMatchObject({ code: "player_not_found" });
    });

    it("says offline for someone who is not an account and not connected", async () => {
        const { rings, connect, getRelationship } = setup();
        const alice = connect("alice", ROOM_A);
        getRelationship.mockRejectedValueOnce(new FriendsError("player_not_found", 404));
        expect((await rings.ring(alice, "ghost")).outcome).toBe("offline");
    });

    it("says offline when the friend has no open tab", async () => {
        const { rings, connect } = setup();
        const alice = connect("alice", ROOM_A);
        expect((await rings.ring(alice, "bob")).outcome).toBe("offline");
    });

    it("says busy for a friend who does not want to be disturbed", async () => {
        const { rings, connect, statuses, sent } = setup();
        const alice = connect("alice", ROOM_A);
        const statusOf: Record<string, AvailabilityStatus> = {
            bob: AvailabilityStatus.BUSY,
            carol: AvailabilityStatus.DO_NOT_DISTURB,
            dave: AvailabilityStatus.BACK_IN_A_MOMENT,
        };
        for (const [userUuid, status] of Object.entries(statusOf)) {
            connect(userUuid, ROOM_B);
            statuses.set(userUuid, status);
        }
        const answers = await Promise.all(Object.keys(statusOf).map((userUuid) => rings.ring(alice, userUuid)));
        expect(answers.map((answer) => answer.outcome)).toEqual(["busy", "busy", "busy"]);
        expect(sent).toEqual([]);

        statuses.set("bob", AvailabilityStatus.AWAY);
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
    });

    it("says busy for a friend who turned busy while the room was looked up", async () => {
        const { rings, connect, statuses, lookupPlace, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        let answer: (place: FriendPlace | null) => void = () => undefined;
        lookupPlace.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const ringing = rings.ring(alice, "bob");
        await vi.waitFor(() => expect(lookupPlace).toHaveBeenCalled());
        statuses.set("bob", AvailabilityStatus.DO_NOT_DISTURB);
        answer(PLACES[ROOM_A]);
        expect((await ringing).outcome).toBe("busy");
        expect(updatesTo(bob)).toEqual([]);
    });

    it("says busy for a friend someone else is already ringing", async () => {
        const { rings, connect } = setup();
        const alice = connect("alice", ROOM_A);
        const carol = connect("carol", ROOM_A);
        connect("bob", ROOM_B);
        expect((await rings.ring(carol, "bob")).outcome).toBe("ringing");
        expect((await rings.ring(alice, "bob")).outcome).toBe("busy");
    });

    it("rings one friend at a time, from any tab", async () => {
        const { rings, connect } = setup();
        const alice1 = connect("alice", ROOM_A);
        const alice2 = connect("alice", ROOM_B);
        connect("bob", ROOM_B);
        connect("carol", ROOM_B);
        expect((await rings.ring(alice1, "bob")).outcome).toBe("ringing");
        expect((await rings.ring(alice1, "carol")).outcome).toBe("already_ringing");
        expect((await rings.ring(alice2, "carol")).outcome).toBe("already_ringing");
    });

    it("does not start two rings when the caller rings twice at once", async () => {
        const { rings, connect } = setup();
        const alice = connect("alice", ROOM_A);
        connect("bob", ROOM_B);
        connect("carol", ROOM_B);
        const answers = await Promise.all([rings.ring(alice, "bob"), rings.ring(alice, "carol")]);
        expect(answers.map((answer) => answer.outcome)).toEqual(["ringing", "already_ringing"]);
    });

    it("does not ring for a caller who left while Orbit was asked", async () => {
        const { rings, connect, close, getRelationship, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        let answer: (relationship: OrbitFriendRelationship) => void = () => undefined;
        getRelationship.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const ringing = rings.ring(alice, "bob");
        close(alice);
        answer(friends());
        expect((await ringing).outcome).toBe("not_allowed");
        expect(updatesTo(bob)).toEqual([]);
    });

    it("stops after 30 seconds with no answer, and lets the caller invite again at once", async () => {
        const { rings, connect, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");

        vi.advanceTimersByTime(29_999);
        expect(updatesTo(alice)).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(updatesTo(bob)[1]).toEqual({ $case: "ringEnded", ringEnded: { ringId: "ring-1", reason: "expired" } });
        expect(updatesTo(alice)).toEqual([
            { $case: "ringResult", ringResult: { ringId: "ring-1", targetUuid: "bob", result: "no_answer" } },
        ]);
        expect(vi.getTimerCount()).toBe(0);

        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
    });

    it("holds the caller back 1 minute after the second and third unanswered invites, then 5 minutes", async () => {
        const { rings, connect } = setup();
        const alice = connect("alice", ROOM_A);
        connect("bob", ROOM_B);
        const unanswered = async () => {
            const answer = await rings.ring(alice, "bob");
            expect(answer.outcome).toBe("ringing");
            vi.advanceTimersByTime(30_000);
        };

        // 1st: the 2nd works at once.
        await unanswered();
        // 2nd: one minute.
        await unanswered();
        expect(await rings.ring(alice, "bob")).toEqual({ outcome: "too_soon", ringId: "", retryAfterSeconds: 60 });
        vi.advanceTimersByTime(59_000);
        expect((await rings.ring(alice, "bob")).retryAfterSeconds).toBe(1);
        vi.advanceTimersByTime(1000);
        // 3rd: one minute.
        await unanswered();
        expect((await rings.ring(alice, "bob")).retryAfterSeconds).toBe(60);
        vi.advanceTimersByTime(60_000);
        // 4th: five minutes, and every one after it.
        await unanswered();
        expect((await rings.ring(alice, "bob")).retryAfterSeconds).toBe(300);
        vi.advanceTimersByTime(300_000);
        await unanswered();
        expect((await rings.ring(alice, "bob")).retryAfterSeconds).toBe(300);
    });

    it("starts the count over once the friend comes over", async () => {
        const { rings, connect } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");
        vi.advanceTimersByTime(30_000);
        await rings.ring(alice, "bob");
        vi.advanceTimersByTime(30_000);
        expect((await rings.ring(alice, "bob")).outcome).toBe("too_soon");

        vi.advanceTimersByTime(60_000);
        await rings.ring(alice, "bob");
        rings.reply(bob, "ring-3", "accept");
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
        vi.advanceTimersByTime(30_000);
        // Back to the start: the next invite works at once.
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
    });

    it("starts the count over after 30 minutes without an invite to that friend", async () => {
        const { rings, connect } = setup();
        const alice = connect("alice", ROOM_A);
        connect("bob", ROOM_B);
        const unanswered = async () => {
            await rings.ring(alice, "bob");
            vi.advanceTimersByTime(30_000 + 300_000);
        };
        await unanswered();
        await unanswered();
        await unanswered();
        await rings.ring(alice, "bob");
        vi.advanceTimersByTime(30_000);
        expect((await rings.ring(alice, "bob")).retryAfterSeconds).toBeGreaterThan(0);

        vi.advanceTimersByTime(30 * 60_000);
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
        vi.advanceTimersByTime(30_000);
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
    });

    it("holds back only that caller, towards only that friend", async () => {
        const { rings, connect, close } = setup();
        const alice = connect("alice", ROOM_A);
        const carol = connect("carol", ROOM_A);
        connect("bob", ROOM_B);
        const dave = connect("dave", ROOM_B);
        await rings.ring(alice, "bob");
        vi.advanceTimersByTime(30_000);
        expect((await rings.ring(alice, "dave")).outcome).toBe("ringing");
        expect((await rings.ring(carol, "bob")).outcome).toBe("ringing");
        close(dave);
        close(carol);
        // Bob may ring Alice: the cooldown is one way.
        const bob = connect("bob", ROOM_B);
        expect((await rings.ring(bob, "alice")).outcome).toBe("ringing");
    });

    it("lets the caller stop the ring from any of their tabs, and invite again at once", async () => {
        const { rings, connect, updatesTo } = setup();
        const alice1 = connect("alice", ROOM_A);
        const alice2 = connect("alice", ROOM_B);
        const bob = connect("bob", ROOM_B);
        await rings.ring(alice1, "bob");

        expect(rings.reply(bob, "ring-1", "stop").ok).toBe(false);
        expect(rings.reply(alice2, "ring-1", "stop")).toEqual({ ok: true, playUri: "", callerUuid: "" });
        expect(updatesTo(bob)[1]).toEqual({ $case: "ringEnded", ringEnded: { ringId: "ring-1", reason: "stopped" } });
        expect(updatesTo(alice1)).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
        expect(rings.reply(alice2, "ring-1", "stop").ok).toBe(false);
        expect((await rings.ring(alice1, "bob")).outcome).toBe("ringing");
    });

    it("sends the friend to the caller's room when they accept", async () => {
        const { rings, connect, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob1 = connect("bob", ROOM_B);
        const bob2 = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");

        expect(rings.reply(alice, "ring-1", "accept").ok).toBe(false);
        expect(rings.reply(bob1, "ring-1", "accept")).toEqual({ ok: true, playUri: ROOM_A, callerUuid: "alice" });
        expect(updatesTo(bob1)).toHaveLength(1);
        expect(updatesTo(bob2)[1]).toEqual({ $case: "ringEnded", ringEnded: { ringId: "ring-1", reason: "answered" } });
        expect(updatesTo(alice)).toEqual([
            { $case: "ringResult", ringResult: { ringId: "ring-1", targetUuid: "bob", result: "accepted" } },
        ]);
        expect(rings.reply(bob2, "ring-1", "decline").ok).toBe(false);

        // No timeout after an answer, and no cooldown after an accept.
        vi.advanceTimersByTime(30_000);
        expect(updatesTo(alice)).toHaveLength(1);
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
    });

    it("tells the caller once when their friend walks into their room", async () => {
        const { rings, connect, close, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");
        rings.reply(bob, "ring-1", "accept");
        close(bob);

        rings.joined(connect("carol", ROOM_A));
        rings.joined(connect("bob", ROOM_B));
        expect(updatesTo(alice)).toHaveLength(1);

        rings.joined(connect("bob", ROOM_A));
        rings.joined(connect("bob", ROOM_A));
        expect(updatesTo(alice)).toEqual([
            { $case: "ringResult", ringResult: { ringId: "ring-1", targetUuid: "bob", result: "accepted" } },
            { $case: "ringResult", ringResult: { ringId: "ring-1", targetUuid: "bob", result: "arrived" } },
        ]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("says they came at once when the friend accepts from the caller's own room", async () => {
        const { rings, connect, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_A);
        await rings.ring(alice, "bob");

        expect(rings.reply(bob, "ring-1", "accept")).toEqual({ ok: true, playUri: ROOM_A, callerUuid: "alice" });
        expect(updatesTo(alice)).toEqual([
            { $case: "ringResult", ringResult: { ringId: "ring-1", targetUuid: "bob", result: "arrived" } },
        ]);
        // Nothing left to wait for.
        rings.joined(bob);
        expect(updatesTo(alice)).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stops waiting for the friend after 3 minutes", async () => {
        const { rings, connect, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");
        rings.reply(bob, "ring-1", "accept");

        vi.advanceTimersByTime(3 * 60 * 1000);
        expect(vi.getTimerCount()).toBe(0);
        rings.joined(connect("bob", ROOM_A));
        expect(updatesTo(alice)).toHaveLength(1);
    });

    it("stops waiting for the friend when the caller's tab closes", async () => {
        const { rings, connect, close, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");
        rings.reply(bob, "ring-1", "accept");

        close(alice);
        expect(vi.getTimerCount()).toBe(0);
        rings.joined(connect("bob", ROOM_A));
        expect(updatesTo(alice)).toHaveLength(1);
    });

    it("tells the caller when the friend declines, and lets them invite again at once", async () => {
        const { rings, connect, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob1 = connect("bob", ROOM_B);
        const bob2 = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");

        expect(rings.reply(alice, "ring-1", "decline").ok).toBe(false);
        expect(rings.reply(bob2, "ring-1", "decline")).toEqual({ ok: true, playUri: "", callerUuid: "" });
        expect(updatesTo(bob1)[1]).toEqual({ $case: "ringEnded", ringEnded: { ringId: "ring-1", reason: "answered" } });
        expect(updatesTo(bob2)).toHaveLength(1);
        expect(updatesTo(alice)).toEqual([
            { $case: "ringResult", ringResult: { ringId: "ring-1", targetUuid: "bob", result: "declined" } },
        ]);
        expect(vi.getTimerCount()).toBe(0);
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
    });

    it("refuses unknown rings and actions", async () => {
        const { rings, connect } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        expect(rings.reply(bob, "nope", "accept")).toEqual({ ok: false, playUri: "", callerUuid: "" });
        await rings.ring(alice, "bob");
        expect(rings.reply(bob, "ring-1", "snooze").ok).toBe(false);
        expect(rings.reply(connect("carol", ROOM_B), "ring-1", "accept").ok).toBe(false);
    });

    it("stops the ring when the caller's tab closes", async () => {
        const { rings, connect, close, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const otherAlice = connect("alice", ROOM_B);
        const bob = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");

        // Another tab of the caller closing changes nothing.
        close(otherAlice);
        expect(updatesTo(bob)).toHaveLength(1);

        close(alice);
        expect(updatesTo(bob)[1]).toEqual({ $case: "ringEnded", ringEnded: { ringId: "ring-1", reason: "stopped" } });
        expect(updatesTo(alice)).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
        expect((await rings.ring(connect("alice", ROOM_A), "bob")).outcome).toBe("ringing");
    });

    it("ends as no answer when the friend's last tab closes", async () => {
        const { rings, connect, close, updatesTo } = setup();
        const alice = connect("alice", ROOM_A);
        const bob1 = connect("bob", ROOM_B);
        const bob2 = connect("bob", ROOM_B);
        await rings.ring(alice, "bob");

        close(bob1);
        expect(updatesTo(alice)).toEqual([]);
        close(bob2);
        expect(updatesTo(alice)).toEqual([
            { $case: "ringResult", ringResult: { ringId: "ring-1", targetUuid: "bob", result: "no_answer" } },
        ]);
        expect(vi.getTimerCount()).toBe(0);
        connect("bob", ROOM_B);
        expect((await rings.ring(alice, "bob")).outcome).toBe("ringing");
    });

    it("forgets callers who have not invited lately", async () => {
        const { rings, connect } = setup();
        const alice = connect("alice", ROOM_A);
        connect("bob", ROOM_B);
        connect("carol", ROOM_B);
        const cooldowns = (rings as unknown as { cooldowns: Map<string, unknown> }).cooldowns;

        await rings.ring(alice, "bob");
        rings.reply(alice, "ring-1", "stop");
        expect(cooldowns.size).toBe(1);

        vi.advanceTimersByTime(30 * 60 * 1000);
        await rings.ring(alice, "carol");
        rings.reply(alice, "ring-2", "stop");
        expect(Array.from(cooldowns.keys())).toEqual(["alice carol"]);
    });

    it("does not ring someone in a quiet room, and says which rule it was", async () => {
        const { rings, connect, updatesTo, getRingReach } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        connect("bob", ROOM_A);

        getRingReach.mockResolvedValueOnce("off");
        await expect(rings.ring(alice, "bob")).resolves.toMatchObject({ outcome: "quiet", ringId: "" });
        // Every room they have a tab in is asked about: one quiet one is enough.
        expect(getRingReach).toHaveBeenCalledWith("alice", [ROOM_B, ROOM_A]);
        getRingReach.mockResolvedValueOnce("members");
        await expect(rings.ring(alice, "bob")).resolves.toMatchObject({ outcome: "not_allowed" });
        expect(updatesTo(bob)).toEqual([]);
        // A refusal is no ring: no wait before the next one.
        await expect(rings.ring(alice, "bob")).resolves.toMatchObject({ outcome: "ringing" });
    });

    it("applies the house rules to guests too, and rings nobody when they cannot be asked", async () => {
        const { rings, connect, updatesTo, getRingReach } = setup();
        const guest = connect("guest", ROOM_A, { isLogged: false, world: "w" });
        const other = connect("other", ROOM_A, { isLogged: false, world: "w" });
        getRingReach.mockResolvedValueOnce("off");
        await expect(rings.ring(guest, "other")).resolves.toMatchObject({ outcome: "quiet" });
        getRingReach.mockRejectedValueOnce(new Error("Orbit is down"));
        await expect(rings.ring(guest, "other")).rejects.toThrow("Orbit is down");
        expect(updatesTo(other)).toEqual([]);
    });

    it("does not ring when they moved to another room while the rules were asked", async () => {
        const { rings, connect, getRingReach } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        getRingReach.mockImplementationOnce(() => {
            bob.data.roomId = ROOM_A;
            return Promise.resolve("ok");
        });
        await expect(rings.ring(alice, "bob")).resolves.toMatchObject({ outcome: "busy" });
    });

    it("leaves the room and its link off the card when the caller's place hides it", async () => {
        const { rings, connect, updatesTo, lookupPlace } = setup();
        const alice = connect("alice", ROOM_A);
        const bobElsewhere = connect("bob", ROOM_B);
        const bobHere = connect("bob", ROOM_A);
        lookupPlace.mockResolvedValueOnce({ universe: "Acme", world: "Office", room: "Lobby", hideRoomName: true });
        await rings.ring(alice, "bob");
        expect(updatesTo(bobElsewhere)[0]).toMatchObject({
            ringIncoming: { playUri: "", roomName: "", worldName: "Office", sameRoom: false },
        });
        expect(updatesTo(bobHere)[0]).toMatchObject({ ringIncoming: { playUri: "", roomName: "", sameRoom: true } });
        // "Come over" still says where to go.
        expect(rings.reply(bobElsewhere, "ring-1", "accept")).toMatchObject({ ok: true, playUri: ROOM_A });
    });

    it("names no room and gives no link when Orbit did not say where the caller is", async () => {
        const { rings, connect, updatesTo, lookupPlace } = setup();
        const alice = connect("alice", ROOM_A);
        const bob = connect("bob", ROOM_B);
        lookupPlace.mockResolvedValueOnce(undefined);
        await rings.ring(alice, "bob");
        expect(updatesTo(bob)[0]).toMatchObject({
            ringIncoming: { playUri: "", roomName: "", worldName: "", universeName: "", sameRoom: false },
        });
    });
});
