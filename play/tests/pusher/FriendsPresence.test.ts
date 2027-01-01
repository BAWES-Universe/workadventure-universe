import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FriendPresence, FriendsUpdateMessage } from "@workadventure/messages";
import { AvailabilityStatus } from "@workadventure/messages";
import type { FriendsSocket, PresenceSession } from "../../src/pusher/services/FriendsPresence";
import {
    cleanRoomName,
    computePresence,
    FriendsPresence,
    liveStatus,
    mostAvailableStatus,
} from "../../src/pusher/services/FriendsPresence";
import type { FriendPlace } from "../../src/pusher/services/FriendsService";

vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_URL: undefined, ADMIN_API_TOKEN: undefined }));

type FakeSocketData = ReturnType<FriendsSocket["getUserData"]>;

class FakeSocket implements FriendsSocket {
    public readonly data: FakeSocketData;
    constructor(userUuid: string, roomId = "", options: Partial<FakeSocketData> = {}) {
        this.data = {
            userUuid,
            isLogged: true,
            roomId,
            roomName: "Room",
            availabilityStatus: AvailabilityStatus.ONLINE,
            disconnecting: false,
            tags: [],
            characterTextures: [],
            ...options,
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
    [ROOM_B]: { universe: "Acme", world: "Office", room: "Garden" },
};

function setup(lookupPlaces = vi.fn((uris: string[]) => Promise.resolve(lookupFrom(uris)))) {
    const sent: { socket: FakeSocket; message: FriendsUpdateMessage }[] = [];
    const presence = new FriendsPresence<FakeSocket>({
        send: (socket, message) => sent.push({ socket, message }),
        lookupPlaces,
    });
    return { presence, sent, lookupPlaces };
}

function lookupFrom(uris: string[]): Record<string, FriendPlace | null> {
    return Object.fromEntries(uris.map((uri) => [uri, PLACES[uri] ?? null]));
}

function presencesSentTo(sent: { socket: FakeSocket; message: FriendsUpdateMessage }[], socket: FakeSocket) {
    return sent
        .filter((entry) => entry.socket === socket)
        .map((entry) => (entry.message.update?.$case === "presence" ? entry.message.update.presence : undefined));
}

function session(playUri: string, availabilityStatus: AvailabilityStatus, joinedAt: number): PresenceSession {
    return { playUri, roomName: "Fallback", availabilityStatus, joinedAt, woka: [] };
}

describe("computePresence", () => {
    const places = new Map<string, FriendPlace | null>(Object.entries(PLACES));

    it("is offline with no session", () => {
        expect(computePresence([], true, places)).toEqual({
            online: false,
            locationHidden: false,
            availabilityStatus: AvailabilityStatus.UNCHANGED,
            sessions: [],
        } satisfies FriendPresence);
    });

    it("lists the most recently joined session first, with the room names", () => {
        const presence = computePresence(
            [session(ROOM_A, AvailabilityStatus.AWAY, 1), session(ROOM_B, AvailabilityStatus.BUSY, 2)],
            true,
            places
        );
        expect(presence.online).toBe(true);
        expect(presence.locationHidden).toBe(false);
        expect(presence.sessions.map((s) => s.roomName)).toEqual(["Garden", "Lobby"]);
        expect(presence.sessions[0]).toEqual({
            playUri: ROOM_B,
            universeName: "Acme",
            worldName: "Office",
            roomName: "Garden",
            availabilityStatus: AvailabilityStatus.BUSY,
        });
    });

    it("takes the most available status of the sessions", () => {
        const presence = computePresence(
            [
                session(ROOM_A, AvailabilityStatus.DO_NOT_DISTURB, 1),
                session(ROOM_B, AvailabilityStatus.AWAY, 2),
                session(ROOM_B, AvailabilityStatus.BUSY, 3),
            ],
            true,
            places
        );
        expect(presence.availabilityStatus).toBe(AvailabilityStatus.AWAY);
        expect(mostAvailableStatus([AvailabilityStatus.BUSY, AvailabilityStatus.ONLINE])).toBe(
            AvailabilityStatus.ONLINE
        );
        expect(mostAvailableStatus([AvailabilityStatus.UNCHANGED])).toBe(AvailabilityStatus.ONLINE);
        expect(mostAvailableStatus([])).toBe(AvailabilityStatus.UNCHANGED);
    });

    it("hides the sessions when the friend keeps their location to themselves", () => {
        expect(computePresence([session(ROOM_A, AvailabilityStatus.BUSY, 1)], false, places)).toEqual({
            online: true,
            locationHidden: true,
            availabilityStatus: AvailabilityStatus.BUSY,
            sessions: [],
        } satisfies FriendPresence);
    });

    it("falls back to the tab's room name when the room is unknown", () => {
        const presence = computePresence(
            [session("https://play.test/@/x/y/z", AvailabilityStatus.ONLINE, 1)],
            true,
            places
        );
        expect(presence.sessions[0]).toMatchObject({ universeName: "", worldName: "", roomName: "Fallback" });
    });

    it("trims and caps the room name sent by the browser", () => {
        expect(cleanRoomName("  Lobby  ")).toBe("Lobby");
        expect(cleanRoomName("x".repeat(200))).toHaveLength(80);
    });
});

/** What someone reads who is told no place: the same as for a friend who hides where they are. */
const JUST_ONLINE = { online: true, locationHidden: true, sessions: [] };

describe("FriendsPresence", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("tracks only signed-in sockets", () => {
        const { presence } = setup();
        const guest = new FakeSocket("guest", ROOM_A, { isLogged: false });
        const alice = new FakeSocket("alice", ROOM_A);
        presence.track(guest);
        presence.track(alice);
        expect(presence.socketsOf("guest")).toEqual([]);
        expect(presence.socketsOf("alice")).toEqual([alice]);
        presence.untrack(alice);
        expect(presence.socketsOf("alice")).toEqual([]);
    });

    it("sends one update for a burst of changes", async () => {
        const { presence, sent } = setup();
        const watcher = new FakeSocket("bob");
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);

        // A room change: the old tab leaves, the new one joins.
        const oldTab = new FakeSocket("alice", ROOM_A);
        presence.track(oldTab);
        await vi.advanceTimersByTimeAsync(600);
        sent.length = 0;

        presence.untrack(oldTab);
        presence.track(new FakeSocket("alice", ROOM_B));
        await vi.advanceTimersByTimeAsync(600);

        const updates = presencesSentTo(sent, watcher);
        expect(updates).toHaveLength(1);
        expect(updates[0]?.uuid).toBe("alice");
        expect(updates[0]?.presence?.online).toBe(true);
        expect(updates[0]?.presence?.sessions.map((s) => s.roomName)).toEqual(["Garden"]);
    });

    it("tells watchers about status changes and leaving", async () => {
        const { presence, sent } = setup();
        const watcher = new FakeSocket("bob");
        const alice = new FakeSocket("alice", ROOM_A);
        presence.track(alice);
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);

        presence.setStatus(alice, AvailabilityStatus.BUSY);
        await vi.advanceTimersByTimeAsync(600);
        expect(presencesSentTo(sent, watcher).at(-1)?.presence?.availabilityStatus).toBe(AvailabilityStatus.BUSY);

        presence.setStatus(alice, AvailabilityStatus.UNCHANGED);
        presence.setStatus(alice, AvailabilityStatus.BUSY);
        await vi.advanceTimersByTimeAsync(600);
        expect(presencesSentTo(sent, watcher)).toHaveLength(1);

        presence.untrack(alice);
        await vi.advanceTimersByTimeAsync(600);
        expect(presencesSentTo(sent, watcher).at(-1)?.presence).toEqual({
            online: false,
            locationHidden: false,
            availabilityStatus: AvailabilityStatus.UNCHANGED,
            sessions: [],
        });
    });

    it("sends each watcher the presence their friendship allows", async () => {
        const { presence, sent, lookupPlaces } = setup();
        const seesLocation = new FakeSocket("bob");
        const doesNot = new FakeSocket("carol");
        presence.watch(seesLocation, [{ uuid: "alice", shareLocation: true }]);
        presence.watch(doesNot, [{ uuid: "alice", shareLocation: false }]);

        presence.track(new FakeSocket("alice", ROOM_A));
        await vi.advanceTimersByTimeAsync(600);

        expect(presencesSentTo(sent, seesLocation)[0]?.presence?.sessions).toHaveLength(1);
        expect(presencesSentTo(sent, doesNot)[0]?.presence).toMatchObject({
            online: true,
            locationHidden: true,
            sessions: [],
        });
        expect(lookupPlaces).toHaveBeenCalledTimes(1);
    });

    it("looks up the room of a session that started while names were being looked up", async () => {
        let release: () => void = () => undefined;
        const lookupPlaces = vi.fn((uris: string[]) =>
            uris.includes(ROOM_A)
                ? new Promise<Record<string, FriendPlace | null>>((resolve) => {
                      release = () => resolve(lookupFrom(uris));
                  })
                : Promise.resolve(lookupFrom(uris))
        );
        const { presence, sent } = setup(lookupPlaces);
        const watcher = new FakeSocket("bob");
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);
        presence.track(new FakeSocket("alice", ROOM_A));
        await vi.advanceTimersByTimeAsync(600);

        presence.track(new FakeSocket("alice", ROOM_B));
        release();
        await vi.advanceTimersByTimeAsync(0);

        const first = presencesSentTo(sent, watcher)[0];
        expect(first?.presence?.sessions.map((s) => s.worldName)).toEqual(["Office", "Office"]);
        expect(lookupPlaces).toHaveBeenCalledWith([ROOM_B]);
    });

    it("re-pushes the presence with the new location setting", async () => {
        const { presence, sent } = setup();
        const watcher = new FakeSocket("bob");
        presence.track(new FakeSocket("alice", ROOM_A));
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);
        await vi.advanceTimersByTimeAsync(600);
        sent.length = 0;

        presence.setShareLocation("alice", false);
        await vi.advanceTimersByTimeAsync(600);
        expect(presencesSentTo(sent, watcher)[0]?.presence?.locationHidden).toBe(true);
    });

    it("replaces a socket's watches when its list is fetched again", async () => {
        const { presence, sent } = setup();
        const watcher = new FakeSocket("bob");
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);
        presence.watch(watcher, [{ uuid: "dave", shareLocation: true }]);

        presence.track(new FakeSocket("alice", ROOM_A));
        presence.track(new FakeSocket("dave", ROOM_B));
        await vi.advanceTimersByTimeAsync(600);

        expect(presencesSentTo(sent, watcher).map((update) => update?.uuid)).toEqual(["dave"]);
    });

    it("stops pushing to a closed or closing socket", async () => {
        const { presence, sent } = setup();
        const closed = new FakeSocket("bob");
        const closing = new FakeSocket("carol");
        presence.watch(closed, [{ uuid: "alice", shareLocation: true }]);
        presence.watch(closing, [{ uuid: "alice", shareLocation: true }]);
        presence.untrack(closed);
        closing.data.disconnecting = true;

        presence.track(new FakeSocket("alice", ROOM_A));
        await vi.advanceTimersByTimeAsync(600);
        expect(sent).toEqual([]);
    });

    it("unlinks two players on every tab, both ways", async () => {
        const { presence, sent } = setup();
        const aliceTab = new FakeSocket("alice", ROOM_A);
        const bobTab = new FakeSocket("bob", ROOM_B);
        presence.track(aliceTab);
        presence.track(bobTab);
        presence.watch(aliceTab, [{ uuid: "bob", shareLocation: true }]);
        presence.watch(bobTab, [
            { uuid: "alice", shareLocation: true },
            { uuid: "dave", shareLocation: true },
        ]);
        await vi.advanceTimersByTimeAsync(600);
        sent.length = 0;

        presence.unlink("alice", "bob");
        presence.setStatus(aliceTab, AvailabilityStatus.BUSY);
        presence.setStatus(bobTab, AvailabilityStatus.BUSY);
        presence.track(new FakeSocket("dave", ROOM_A));
        await vi.advanceTimersByTimeAsync(600);

        expect(
            sent.map((entry) => [entry.socket.data.userUuid, presencesSentTo([entry], entry.socket)[0]?.uuid])
        ).toEqual([["bob", "dave"]]);
    });

    describe("a friends list that was loading when somebody was blocked or removed", () => {
        const list = [{ uuid: "bob" }, { uuid: "carol" }];

        it("is not used for that person: the block wins", () => {
            const { presence } = setup();
            const load = presence.startListLoad();
            presence.unlink("alice", "bob");
            expect(presence.withoutUnlinked(load, "alice", list)).toEqual([{ uuid: "carol" }]);
            // The other side of the pair, too
            expect(presence.withoutUnlinked(load, "bob", [{ uuid: "alice" }])).toEqual([]);
            presence.finishListLoad(load);
        });

        it("keeps everyone in a list that began after the block", () => {
            const { presence } = setup();
            const earlier = presence.startListLoad();
            presence.unlink("alice", "bob");
            const later = presence.startListLoad();
            expect(presence.withoutUnlinked(later, "alice", list)).toEqual(list);
            presence.finishListLoad(earlier);
            presence.finishListLoad(later);
        });

        it("forgets the block once no list needs it, so it cannot hide anyone later", () => {
            const { presence } = setup();
            const load = presence.startListLoad();
            presence.unlink("alice", "bob");
            presence.finishListLoad(load);
            expect(presence.withoutUnlinked(presence.startListLoad(), "alice", list)).toEqual(list);
        });

        it("does not tell the blocked person where Bob is, and Bob is not watched again", async () => {
            const { presence, sent } = setup();
            const aliceTab = new FakeSocket("alice", ROOM_A);
            const bobTab = new FakeSocket("bob", ROOM_B);
            presence.track(aliceTab);
            presence.track(bobTab);
            await vi.advanceTimersByTimeAsync(600);
            sent.length = 0;

            // Alice's list starts loading, Bob blocks her, then the list (which still has Bob) comes back.
            const load = presence.startListLoad();
            presence.unlink("alice", "bob");
            const friends = presence
                .withoutUnlinked(load, "alice", [{ uuid: "bob", shareLocation: true }])
                .map((friend) => ({ uuid: friend.uuid, shareLocation: friend.shareLocation }));
            presence.watch(aliceTab, friends);
            presence.finishListLoad(load);

            presence.setStatus(bobTab, AvailabilityStatus.BUSY);
            await vi.advanceTimersByTimeAsync(600);
            expect(sent).toEqual([]);
        });
    });

    it("looks room names up once and caches them", async () => {
        const { presence, lookupPlaces } = setup();
        presence.track(new FakeSocket("alice", ROOM_A));
        presence.track(new FakeSocket("dave", ROOM_A));
        presence.track(new FakeSocket("erin", ROOM_B));

        const friends = [
            { uuid: "alice", shareLocation: true },
            { uuid: "dave", shareLocation: true },
            { uuid: "erin", shareLocation: true },
            { uuid: "frank", shareLocation: true },
        ];
        const presences = await presence.presencesOf(friends);
        expect(presences.get("alice")?.sessions[0]?.roomName).toBe("Lobby");
        expect(presences.get("frank")?.online).toBe(false);
        expect(lookupPlaces).toHaveBeenCalledTimes(1);
        expect(lookupPlaces.mock.calls[0]?.[0].sort()).toEqual([ROOM_A, ROOM_B].sort());

        await presence.presencesOf(friends);
        expect(lookupPlaces).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
        await presence.presencesOf(friends);
        expect(lookupPlaces).toHaveBeenCalledTimes(2);
    });

    it("asks for at most 50 rooms at a time", async () => {
        const { presence, lookupPlaces } = setup();
        const friends = Array.from({ length: 120 }, (_, i) => {
            presence.track(new FakeSocket(`user${i}`, `https://play.test/@/u/w/room${i}`));
            return { uuid: `user${i}`, shareLocation: true };
        });
        await presence.presencesOf(friends);
        expect(lookupPlaces.mock.calls.map((call) => call[0].length)).toEqual([50, 50, 20]);
    });

    it("gives a room kept to chosen roles its name and address only to those who may go in", async () => {
        const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
        const lookup = vi.fn((uris: string[], viewerUuid?: string) =>
            Promise.resolve(
                Object.fromEntries(
                    uris.map((uri) => [
                        uri,
                        viewerUuid === "carol" ? { ...kept, room: "Finance", restricted: false } : kept,
                    ])
                )
            )
        );
        const { presence, sent } = setup(lookup);
        const bob = new FakeSocket("bob");
        const carol = new FakeSocket("carol");
        presence.watch(bob, [{ uuid: "alice", shareLocation: true }]);
        presence.watch(carol, [{ uuid: "alice", shareLocation: true }]);
        presence.track(new FakeSocket("alice", ROOM_A, { roomName: "Finance" }));
        await vi.advanceTimersByTimeAsync(600);

        expect(presencesSentTo(sent, bob).at(-1)?.presence).toMatchObject(JUST_ONLINE);
        expect(presencesSentTo(sent, carol).at(-1)?.presence?.sessions[0]).toMatchObject({
            playUri: ROOM_A,
            roomName: "Finance",
        });

        const listed = async (viewer: string) =>
            (await presence.presencesOf([{ uuid: "alice", shareLocation: true }], viewer)).get("alice")?.sessions[0];
        expect(await listed("bob")).toBeUndefined();
        expect(await listed("carol")).toMatchObject({ playUri: ROOM_A, roomName: "Finance" });
    });

    it("reads the same for a room kept from you as for a hidden place, and leaves out only that tab", async () => {
        const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
        const open: FriendPlace = { universe: "Acme", world: "Office", room: "Lobby" };
        const { presence } = setup(
            vi.fn((uris: string[]) =>
                Promise.resolve(Object.fromEntries(uris.map((uri) => [uri, uri === ROOM_A ? kept : open])))
            )
        );
        const of = async (shareLocation: boolean) =>
            (await presence.presencesOf([{ uuid: "alice", shareLocation }], "bob")).get("alice");
        presence.track(new FakeSocket("alice", ROOM_A, { roomName: "Finance", roomOpenTo: "finance" }));

        expect(await of(true)).toEqual(await of(false));
        expect(await of(true)).toMatchObject(JUST_ONLINE);

        presence.track(new FakeSocket("alice", ROOM_B, { roomName: "Lobby" }));
        expect(await of(true)).toMatchObject({
            locationHidden: false,
            sessions: [{ playUri: ROOM_B, roomName: "Lobby" }],
        });
    });

    describe("a friend in a room kept to chosen roles", () => {
        const inFinance = () => new FakeSocket("alice", ROOM_A, { roomName: "Finance", roomOpenTo: "admin,finance" });

        it("is just online when Orbit does not answer", async () => {
            const { presence, sent } = setup(vi.fn(() => Promise.reject(new Error("Orbit is down"))));
            const bob = new FakeSocket("bob");
            presence.watch(bob, [{ uuid: "alice", shareLocation: true }]);
            presence.track(inFinance());
            await vi.advanceTimersByTimeAsync(600);

            expect(presencesSentTo(sent, bob).at(-1)?.presence).toMatchObject(JUST_ONLINE);
            const list = await presence.presencesOf([{ uuid: "alice", shareLocation: true }], "bob");
            expect(list.get("alice")).toMatchObject(JUST_ONLINE);
        });

        it("is not named when they moved there while Orbit was asked about another room", async () => {
            const socket = new FakeSocket("alice", ROOM_B);
            const lookup = vi.fn((uris: string[]) => {
                // Alice moves while the first question is out
                if (uris.includes(ROOM_B)) {
                    presence.untrack(socket);
                    presence.track(inFinance());
                }
                // What Orbit answers somebody who may not go into the Lobby
                return Promise.resolve({
                    ...lookupFrom(uris),
                    ...(uris.includes(ROOM_A)
                        ? { [ROOM_A]: { universe: "Acme", world: "Office", room: "Private room", restricted: true } }
                        : {}),
                });
            });
            const { presence } = setup(lookup);
            presence.track(socket);

            const list = await presence.presencesOf([{ uuid: "alice", shareLocation: true }], "bob");
            expect(list.get("alice")).toMatchObject(JUST_ONLINE);
        });

        it("is hidden as soon as the room is kept to roles, and shown again when it is opened", async () => {
            let kept = false;
            const { presence, sent } = setup(
                vi.fn((uris: string[]) =>
                    Promise.resolve(
                        kept
                            ? Object.fromEntries(
                                  uris.map((uri) => [
                                      uri,
                                      { universe: "Acme", world: "Office", room: "Private room", restricted: true },
                                  ])
                              )
                            : lookupFrom(uris)
                    )
                )
            );
            const bob = new FakeSocket("bob");
            const alice = new FakeSocket("alice", ROOM_A, { roomName: "Lobby" });
            presence.watch(bob, [{ uuid: "alice", shareLocation: true }]);
            presence.track(alice);
            await vi.advanceTimersByTimeAsync(600);
            expect(presencesSentTo(sent, bob).at(-1)?.presence?.sessions[0]).toMatchObject({ playUri: ROOM_A });

            kept = true;
            alice.data.roomOpenTo = "admin,finance";
            presence.updateRoomRule(alice);
            await vi.advanceTimersByTimeAsync(600);
            expect(presencesSentTo(sent, bob).at(-1)?.presence).toMatchObject(JUST_ONLINE);

            kept = false;
            alice.data.roomOpenTo = "";
            presence.updateRoomRule(alice);
            await vi.advanceTimersByTimeAsync(600);
            expect(presencesSentTo(sent, bob).at(-1)?.presence?.sessions[0]).toMatchObject({
                playUri: ROOM_A,
                roomName: "Lobby",
            });
        });

        it("keeps no yes asked before the room's rule was told again", async () => {
            const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
            const allowed: FriendPlace = { ...kept, room: "Finance", restricted: false };
            let answerOld: () => void = () => {};
            let mayEnter = true;
            const answer = (uris: string[], place: FriendPlace): Record<string, FriendPlace | null> =>
                Object.fromEntries(uris.map((uri) => [uri, place]));
            const lookup = vi.fn((uris: string[], viewerUuid?: string) => {
                if (!viewerUuid) return Promise.resolve(answer(uris, kept));
                if (!mayEnter) return Promise.resolve(answer(uris, kept));
                // Carol's first question: still on its way while her role is taken away
                return new Promise<Record<string, FriendPlace | null>>((resolve) => {
                    answerOld = () => resolve(answer(uris, allowed));
                });
            });
            const { presence } = setup(lookup);
            const alice = new FakeSocket("alice", ROOM_A, { roomOpenTo: "admin,finance" });
            presence.track(alice);
            const ask = async () =>
                (await presence.presencesOf([{ uuid: "alice", shareLocation: true }], "carol")).get("alice")
                    ?.sessions[0];
            const first = ask();
            await vi.advanceTimersByTimeAsync(0);

            mayEnter = false;
            presence.updateRoomRule(alice);
            answerOld();
            await first;

            expect(await ask()).toBeUndefined();
        });

        it("gives no expired yes while Orbit is slow to say it again", async () => {
            const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
            let slow = false;
            const lookup = vi.fn((uris: string[], viewerUuid?: string) => {
                if (viewerUuid && slow) return new Promise<Record<string, FriendPlace | null>>(() => {});
                const place = viewerUuid ? { ...kept, room: "Finance", restricted: false } : kept;
                return Promise.resolve(Object.fromEntries(uris.map((uri) => [uri, place])));
            });
            const { presence } = setup(lookup);
            presence.track(inFinance());
            const ask = async () =>
                (await presence.presencesOf([{ uuid: "alice", shareLocation: true }], "carol")).get("alice")
                    ?.sessions[0];
            expect(await ask()).toMatchObject({ playUri: ROOM_A, roomName: "Finance" });

            slow = true;
            await vi.advanceTimersByTimeAsync(31_000);
            const second = ask();
            await vi.advanceTimersByTimeAsync(10_000);
            expect(await second).toBeUndefined();
        });

        it("asks again after a question Orbit sat on, and sends the friend once a late yes comes", async () => {
            const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
            const yes = { ...kept, room: "Finance", restricted: false };
            const answers: (() => void)[] = [];
            const lookup = vi.fn((uris: string[], viewerUuid?: string) => {
                const answer = (place: FriendPlace) => Object.fromEntries(uris.map((uri) => [uri, place]));
                if (!viewerUuid) return Promise.resolve(answer(kept));
                return new Promise<Record<string, FriendPlace | null>>((resolve) => {
                    answers.push(() => resolve(answer(yes)));
                });
            });
            const { presence, sent } = setup(lookup);
            const carol = new FakeSocket("carol");
            presence.watch(carol, [{ uuid: "alice", shareLocation: true }]);
            presence.track(inFinance());
            await vi.advanceTimersByTimeAsync(10_000);
            expect(presencesSentTo(sent, carol).at(-1)?.presence).toMatchObject(JUST_ONLINE);

            const listed = presence.presencesOf([{ uuid: "alice", shareLocation: true }], "carol");
            await vi.advanceTimersByTimeAsync(10_000);
            await listed;
            expect(answers).toHaveLength(2);

            answers[1]?.();
            await vi.advanceTimersByTimeAsync(1_000);
            expect(presencesSentTo(sent, carol).at(-1)?.presence?.sessions[0]).toMatchObject({
                playUri: ROOM_A,
                roomName: "Finance",
            });
        });

        it.each(["yes first", "failure first"])(
            "keeps the name when the question asked again fails, %s",
            async (order) => {
                const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
                const yes = { ...kept, room: "Finance", restricted: false };
                const answers: { succeed: () => void; fail: () => void }[] = [];
                const lookup = vi.fn((uris: string[], viewerUuid?: string) => {
                    const answer = (place: FriendPlace) => Object.fromEntries(uris.map((uri) => [uri, place]));
                    if (!viewerUuid) return Promise.resolve(answer(kept));
                    return new Promise<Record<string, FriendPlace | null>>((resolve, reject) => {
                        answers.push({
                            succeed: () => resolve(answer(yes)),
                            fail: () => reject(new Error("Orbit is slow")),
                        });
                    });
                });
                const { presence, sent } = setup(lookup);
                const carol = new FakeSocket("carol");
                presence.watch(carol, [{ uuid: "alice", shareLocation: true }]);
                presence.track(inFinance());
                await vi.advanceTimersByTimeAsync(10_000);
                const ask = () => presence.presencesOf([{ uuid: "alice", shareLocation: true }], "carol");
                const listed = ask();
                await vi.advanceTimersByTimeAsync(10_000);
                await listed;
                expect(answers).toHaveLength(2);

                if (order === "yes first") {
                    answers[0]?.succeed();
                    await vi.advanceTimersByTimeAsync(1_000);
                    answers[1]?.fail();
                } else {
                    answers[1]?.fail();
                    await vi.advanceTimersByTimeAsync(1_000);
                    answers[0]?.succeed();
                }
                await vi.advanceTimersByTimeAsync(1_000);

                const named = { playUri: ROOM_A, roomName: "Finance" };
                expect((await ask()).get("alice")?.sessions[0]).toMatchObject(named);
                expect(presencesSentTo(sent, carol).at(-1)?.presence?.sessions[0]).toMatchObject(named);
            }
        );

        it("names the room though every answer is slow, and asks no more for a late one", async () => {
            const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
            const yes = { ...kept, room: "Finance", restricted: false };
            const lookup = vi.fn((uris: string[], viewerUuid?: string) => {
                const answer = (place: FriendPlace) => Object.fromEntries(uris.map((uri) => [uri, place]));
                if (!viewerUuid) return Promise.resolve(answer(kept));
                return new Promise<Record<string, FriendPlace | null>>((resolve) => {
                    setTimeout(() => resolve(answer(yes)), 5_000);
                });
            });
            const { presence, sent } = setup(lookup);
            const viewers = Array.from({ length: 20 }, (_, index) => new FakeSocket(`viewer-${index}`));
            for (const viewer of viewers) presence.watch(viewer, [{ uuid: "alice", shareLocation: true }]);
            const alice = inFinance();
            presence.track(alice);
            // A status change every 4 s, for 28 s
            const change = async (turn: number): Promise<void> => {
                if (turn === 7) return;
                await vi.advanceTimersByTimeAsync(4_000);
                presence.setStatus(alice, turn % 2 ? AvailabilityStatus.ONLINE : AvailabilityStatus.AWAY);
                return change(turn + 1);
            };
            await change(0);

            const asked = lookup.mock.calls.filter(([, viewerUuid]) => !!viewerUuid).length;
            expect(asked).toBeLessThanOrEqual(viewers.length * 2);
            for (const viewer of viewers) {
                expect(presencesSentTo(sent, viewer).at(-1)?.presence?.sessions[0]).toMatchObject({
                    playUri: ROOM_A,
                    roomName: "Finance",
                });
            }
        });

        it("sends a late yes only to the one who was asked about", async () => {
            const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
            const lookup = vi.fn((uris: string[], viewerUuid?: string) => {
                const answer = (place: FriendPlace) => Object.fromEntries(uris.map((uri) => [uri, place]));
                if (viewerUuid !== "carol") return Promise.resolve(answer(kept));
                return new Promise<Record<string, FriendPlace | null>>((resolve) => {
                    setTimeout(() => resolve(answer({ ...kept, room: "Finance", restricted: false })), 5_000);
                });
            });
            const { presence, sent } = setup(lookup);
            const bob = new FakeSocket("bob");
            const carol = new FakeSocket("carol");
            presence.watch(bob, [{ uuid: "alice", shareLocation: true }]);
            presence.watch(carol, [{ uuid: "alice", shareLocation: true }]);
            presence.track(inFinance());
            await vi.advanceTimersByTimeAsync(4_000);
            const toBob = presencesSentTo(sent, bob).length;
            const asked = lookup.mock.calls.length;

            await vi.advanceTimersByTimeAsync(4_000);

            expect(presencesSentTo(sent, carol).at(-1)?.presence?.sessions[0]).toMatchObject({ roomName: "Finance" });
            expect(presencesSentTo(sent, bob)).toHaveLength(toBob);
            expect(lookup.mock.calls).toHaveLength(asked);
        });

        it("sends nothing by an answer that was waiting when the room's rule was told", async () => {
            const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
            let answerBob: () => void = () => {};
            let mayEnter = true;
            const lookup = vi.fn((uris: string[], viewerUuid?: string) => {
                const answer = (place: FriendPlace) => Object.fromEntries(uris.map((uri) => [uri, place]));
                if (!viewerUuid || !mayEnter) return Promise.resolve(answer(kept));
                if (viewerUuid === "carol") return Promise.resolve(answer({ ...kept, restricted: false }));
                return new Promise<Record<string, FriendPlace | null>>((resolve) => {
                    answerBob = () => resolve(answer({ ...kept, restricted: false }));
                });
            });
            const { presence, sent } = setup(lookup);
            const bob = new FakeSocket("bob");
            const carol = new FakeSocket("carol");
            const alice = inFinance();
            presence.watch(carol, [{ uuid: "alice", shareLocation: true }]);
            presence.watch(bob, [{ uuid: "alice", shareLocation: true }]);
            presence.track(alice);
            // Carol has her yes; the push still waits for Bob's
            await vi.advanceTimersByTimeAsync(600);

            mayEnter = false;
            presence.updateRoomRule(alice);
            answerBob();
            await vi.advanceTimersByTimeAsync(600);

            for (const socket of [bob, carol]) {
                for (const presenceSent of presencesSentTo(sent, socket)) {
                    expect(presenceSent?.presence?.sessions[0]?.playUri ?? "").toBe("");
                }
            }
        });

        it("asks again about such a room after half a minute", async () => {
            const kept: FriendPlace = { universe: "Acme", world: "Office", room: "Private room", restricted: true };
            let mayEnter = true;
            const lookup = vi.fn((uris: string[], viewerUuid?: string) =>
                Promise.resolve(
                    Object.fromEntries(
                        uris.map((uri) => [
                            uri,
                            viewerUuid && mayEnter ? { ...kept, room: "Finance", restricted: false } : kept,
                        ])
                    )
                )
            );
            const { presence } = setup(lookup);
            presence.track(inFinance());
            const ask = async () =>
                (await presence.presencesOf([{ uuid: "alice", shareLocation: true }], "carol")).get("alice")
                    ?.sessions[0];
            expect(await ask()).toMatchObject({ playUri: ROOM_A, roomName: "Finance" });

            // Carol's role is taken away
            mayEnter = false;
            await vi.advanceTimersByTimeAsync(31_000);
            expect(await ask()).toBeUndefined();
        });
    });

    it.each<[string, () => Promise<Record<string, FriendPlace | null>>]>([
        ["fails", () => Promise.reject(new Error("Orbit is down"))],
        ["finds nothing", () => Promise.resolve({})],
    ])("keeps a private room from a friend when the lookup %s", async (_name, lookup) => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const { presence, sent } = setup(vi.fn(lookup));
        const watcher = new FakeSocket("bob");
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);
        presence.track(new FakeSocket("alice", ROOM_A, { roomName: "Boardroom", roomPrivate: true }));
        await vi.advanceTimersByTimeAsync(600);

        expect(presencesSentTo(sent, watcher).at(-1)?.presence).toMatchObject(JUST_ONLINE);
    });

    it("names a private room to a friend Orbit says may be told", async () => {
        const { presence, sent } = setup(vi.fn((uris: string[]) => Promise.resolve(lookupFrom(uris))));
        const watcher = new FakeSocket("bob");
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);
        presence.track(new FakeSocket("alice", ROOM_A, { roomPrivate: true }));
        await vi.advanceTimersByTimeAsync(600);

        expect(presencesSentTo(sent, watcher).at(-1)?.presence?.sessions[0]).toMatchObject({ playUri: ROOM_A });
    });

    it("sends the tab's room name when the lookup fails", async () => {
        const { presence, sent } = setup(vi.fn(() => Promise.reject(new Error("Orbit is down"))));
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const watcher = new FakeSocket("bob");
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);
        presence.track(new FakeSocket("alice", ROOM_A, { roomName: "  My lobby " }));
        await vi.advanceTimersByTimeAsync(600);

        expect(presencesSentTo(sent, watcher)[0]?.presence?.sessions[0]).toMatchObject({
            universeName: "",
            worldName: "",
            roomName: "My lobby",
        });
    });

    it("does not wait for a lookup that never answers", async () => {
        const { presence, sent } = setup(vi.fn(() => new Promise<Record<string, FriendPlace | null>>(() => {})));
        const watcher = new FakeSocket("bob");
        presence.watch(watcher, [{ uuid: "alice", shareLocation: true }]);
        presence.track(new FakeSocket("alice", ROOM_A));

        await vi.advanceTimersByTimeAsync(600);
        expect(sent).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(3000);
        expect(presencesSentTo(sent, watcher)[0]?.presence?.sessions[0]?.roomName).toBe("Room");
    });

    it("answers a user's status and a room's names for rings", async () => {
        const { presence, lookupPlaces } = setup();
        expect(presence.statusOf("alice")).toBe(AvailabilityStatus.UNCHANGED);
        const busyTab = new FakeSocket("alice", ROOM_A, { availabilityStatus: AvailabilityStatus.BUSY });
        presence.track(busyTab);
        expect(presence.statusOf("alice")).toBe(AvailabilityStatus.BUSY);
        presence.track(new FakeSocket("alice", ROOM_B, { availabilityStatus: AvailabilityStatus.AWAY }));
        expect(presence.statusOf("alice")).toBe(AvailabilityStatus.AWAY);

        await expect(presence.placeOf(ROOM_A)).resolves.toEqual(PLACES[ROOM_A]);
        await expect(presence.placeOf(ROOM_A)).resolves.toEqual(PLACES[ROOM_A]);
        await expect(presence.placeOf("https://play.test/unknown")).resolves.toBeNull();
        expect(lookupPlaces).toHaveBeenCalledTimes(2);
    });
});

describe("FriendsPresence.snapshot", () => {
    it("lists signed-in players with their tabs, status and Woka, and only counts guests and bots", () => {
        const { presence } = setup();
        const woka = [{ id: "body", url: "https://play.test/woka/body.png" }] as FakeSocketData["characterTextures"];
        presence.track(new FakeSocket("alice", ROOM_A, { characterTextures: woka }));
        presence.track(new FakeSocket("alice", ROOM_B, { availabilityStatus: AvailabilityStatus.BUSY }));
        presence.track(new FakeSocket("guest-1", ROOM_A, { isLogged: false }));
        presence.track(new FakeSocket("bot-7", ROOM_A, { isLogged: false, tags: ["bot"] }));

        const snapshot = presence.snapshot();
        expect(snapshot.users).toHaveLength(1);
        expect(snapshot.users[0]).toMatchObject({ uuid: "alice", status: "online" });
        expect(snapshot.users[0].sessions.map((s) => s.playUri).sort()).toEqual([ROOM_A, ROOM_B].sort());
        expect(snapshot.rooms).toEqual({ [ROOM_A]: { guests: 1, bots: 1 } });
    });

    it("forgets a guest or a bot once their socket closes", () => {
        const { presence } = setup();
        const guest = new FakeSocket("guest-1", ROOM_A, { isLogged: false });
        presence.track(guest);
        presence.untrack(guest);
        expect(presence.snapshot()).toMatchObject({ users: [], rooms: {} });
    });

    it("lets invites reach guests, with their status, without listing them as friends", () => {
        const { presence } = setup();
        const guest = new FakeSocket("guest-1", ROOM_A, { isLogged: false });
        const signedIn = new FakeSocket("alice", ROOM_A);
        const bot = new FakeSocket("bot-1", ROOM_A, { isLogged: false, tags: ["bot"] });
        presence.track(guest);
        presence.track(signedIn);
        presence.track(bot);

        expect(presence.reachableSocketsOf("guest-1")).toEqual([guest]);
        expect(presence.reachableSocketsOf("alice")).toEqual([signedIn]);
        expect(presence.reachableSocketsOf("bot-1")).toEqual([]);
        // Friends presence still knows nothing of guests.
        expect(presence.socketsOf("guest-1")).toEqual([]);
        expect(presence.snapshot().users.map((user) => user.uuid)).toEqual(["alice"]);

        expect(presence.reachableStatusOf("guest-1")).toBe(AvailabilityStatus.ONLINE);
        presence.setStatus(guest, AvailabilityStatus.DO_NOT_DISTURB);
        expect(presence.reachableStatusOf("guest-1")).toBe(AvailabilityStatus.DO_NOT_DISTURB);

        presence.untrack(guest);
        expect(presence.reachableSocketsOf("guest-1")).toEqual([]);
        expect(presence.reachableStatusOf("guest-1")).toBe(AvailabilityStatus.UNCHANGED);
    });

    it("reads meetings and calls as busy, a short break as away", () => {
        expect(liveStatus(AvailabilityStatus.ONLINE)).toBe("online");
        expect(liveStatus(AvailabilityStatus.LIVEKIT)).toBe("busy");
        expect(liveStatus(AvailabilityStatus.DO_NOT_DISTURB)).toBe("busy");
        expect(liveStatus(AvailabilityStatus.BACK_IN_A_MOMENT)).toBe("away");
    });
});
