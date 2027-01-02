import { describe, expect, it, vi } from "vitest";
import type { AxiosResponse, InternalAxiosRequestConfig } from "axios";
import { AxiosError, AxiosHeaders } from "axios";
import {
    FriendsError,
    FriendsService,
    OrbitHouseRules,
    PerSocketRateLimiter,
} from "../../src/pusher/services/FriendsService";

vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_URL: undefined, ADMIN_API_TOKEN: undefined }));

function orbitError(status: number, data: unknown, headers: Record<string, string> = {}): AxiosError {
    const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
    const response: AxiosResponse = { status, statusText: "", data, headers, config };
    return new AxiosError(`Request failed with status code ${status}`, "ERR_BAD_REQUEST", config, {}, response);
}

function serviceRejecting(error: Error) {
    const http = {
        get: vi.fn(() => Promise.reject(error)),
        post: vi.fn(() => Promise.reject(error)),
        put: vi.fn(() => Promise.reject(error)),
    };
    return { service: new FriendsService("https://orbit.test", "token", http), http };
}

describe("FriendsService", () => {
    it("is unavailable without an admin", async () => {
        const http = { get: vi.fn(), post: vi.fn(), put: vi.fn() };
        const service = new FriendsService(undefined, undefined, http);
        expect(service.isEnabled()).toBe(false);
        await expect(service.getFriends("alice")).rejects.toEqual(new FriendsError("friends_unavailable"));
        expect(http.get).not.toHaveBeenCalled();
    });

    it("is unavailable, and says so once, with an admin but no token", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const http = { get: vi.fn(), post: vi.fn(), put: vi.fn() };
        const service = new FriendsService("https://orbit.test", undefined, http);
        expect(service.isEnabled()).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        await expect(service.getFriends("alice")).rejects.toEqual(new FriendsError("friends_unavailable"));
        expect(http.get).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it("opens a friend link for a guest without naming them, and asks for a chat ID by name", async () => {
        const card = {
            found: true,
            uuid: "alice",
            name: "Alice",
            characterTextures: [],
            visitCardUrl: "",
            relationship: "none",
        };
        const http = {
            get: vi.fn(() => Promise.resolve({ data: card })),
            post: vi.fn(() => Promise.resolve({ data: { chatId: "@alice:chat" } })),
            put: vi.fn(),
        };
        const service = new FriendsService("https://orbit.test", "token", http);
        await expect(service.openLink("alice-abcdefgh", undefined)).resolves.toEqual(card);
        expect(http.get).toHaveBeenCalledWith(
            "https://orbit.test/api/friends/link",
            expect.objectContaining({ params: { code: "alice-abcdefgh" } })
        );
        await expect(service.messageFirst("bob", "alice")).resolves.toBe("@alice:chat");
        expect(http.post).toHaveBeenCalledWith(
            "https://orbit.test/api/friends/message-first",
            { userUuid: "bob", targetUuid: "alice" },
            expect.anything()
        );
    });

    it("turns Orbit's refusals into their code", async () => {
        const { service } = serviceRejecting(orbitError(403, { error: "no_shared_world" }));
        const refusal = await service.act("alice", "bob", "request").catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(FriendsError);
        expect(refusal).toMatchObject({ code: "no_shared_world", status: 403 });
    });

    it("keeps the code of a rate-limited request", async () => {
        const { service } = serviceRejecting(orbitError(429, { error: "too_many_open_requests" }));
        await expect(service.act("alice", "bob", "request")).rejects.toMatchObject({
            code: "too_many_open_requests",
            status: 429,
        });
    });

    it("lets server errors and unexpected bodies through as they are", async () => {
        const serverError = orbitError(500, { error: "boom" });
        await expect(serviceRejecting(serverError).service.getSettings("alice")).rejects.toBe(serverError);

        const htmlError = orbitError(404, "<html>Not found</html>");
        await expect(serviceRejecting(htmlError).service.search("alice", "bo")).rejects.toBe(htmlError);
    });

    it("calls Orbit with the admin token and parses the answer", async () => {
        const http = {
            get: vi.fn(() =>
                Promise.resolve({
                    data: {
                        friends: [
                            {
                                uuid: "bob",
                                name: null,
                                chatId: null,
                                shareLocation: true,
                                since: null,
                                lastSeenAt: null,
                            },
                        ],
                        incoming: [],
                        outgoing: [],
                        blocked: [],
                        requestBlocked: [],
                    },
                })
            ),
            post: vi.fn(),
            put: vi.fn(),
        };
        const service = new FriendsService("https://orbit.test", "token", http);
        const list = await service.getFriends("alice");
        expect(list.friends[0]?.uuid).toBe("bob");
        expect(http.get).toHaveBeenCalledWith("https://orbit.test/api/friends", {
            headers: { Authorization: "token" },
            params: { userUuid: "alice" },
        });
    });

    it("reads a search answer with a chat ID, and from an Orbit that does not send one yet", async () => {
        const http = {
            get: vi.fn(() =>
                Promise.resolve({
                    data: {
                        results: [
                            {
                                uuid: "bob",
                                name: "Bob",
                                chatId: "@bob:chat",
                                universes: ["Bawes"],
                                relationship: "none",
                            },
                            { uuid: "old", name: "Old", universes: [], relationship: "none" },
                            { uuid: "nochat", name: "No chat", chatId: null, universes: [], relationship: "none" },
                        ],
                    },
                })
            ),
            post: vi.fn(),
            put: vi.fn(),
        };
        const service = new FriendsService("https://orbit.test", "token", http);
        const { results } = await service.search("alice", "bo");
        expect(results.map((result) => result.chatId)).toEqual(["@bob:chat", undefined, null]);
    });

    it("reads the Woka layers of a search result, and from an Orbit that does not send them yet", async () => {
        const layers = [
            { id: "body", url: "https://assets.test/body.png" },
            { id: "hat", url: "https://assets.test/hat.png" },
        ];
        const http = {
            get: vi.fn(() =>
                Promise.resolve({
                    data: {
                        results: [
                            {
                                uuid: "bob",
                                name: "Bob",
                                characterTextures: layers,
                                universes: [],
                                relationship: "none",
                            },
                            { uuid: "old", name: "Old", universes: [], relationship: "none" },
                        ],
                    },
                })
            ),
            post: vi.fn(),
            put: vi.fn(),
        };
        const service = new FriendsService("https://orbit.test", "token", http);
        const { results } = await service.search("alice", "bo");
        expect(results.map((result) => result.characterTextures)).toEqual([layers, undefined]);
    });

    it("reads the Woka layers of friends and requests, and a list from an Orbit that does not send them yet", async () => {
        const layers = [{ id: "body", url: "https://assets.test/body.png" }];
        const list = {
            friends: [
                {
                    uuid: "f",
                    name: "F",
                    chatId: "@f:chat",
                    characterTextures: layers,
                    shareLocation: true,
                    since: null,
                    lastSeenAt: null,
                },
                { uuid: "g", name: "G", chatId: "@g:chat", shareLocation: true, since: null, lastSeenAt: null },
            ],
            incoming: [
                { uuid: "i", name: "I", characterTextures: layers, sharedWorld: null, requestedAt: "2026-11-05" },
            ],
            outgoing: [
                { uuid: "o", name: "O", characterTextures: layers, sentAt: "2026-11-05" },
                { uuid: "p", name: "P", chatId: "@p:chat", sentAt: "2026-11-05" },
            ],
            blocked: [],
            requestBlocked: [],
        };
        const http = { get: vi.fn(() => Promise.resolve({ data: list })), post: vi.fn(), put: vi.fn() };
        const service = new FriendsService("https://orbit.test", "token", http);
        const result = await service.getFriends("alice");
        expect(result.friends.map((friend) => friend.characterTextures)).toEqual([layers, undefined]);
        expect(result.incoming[0].characterTextures).toEqual(layers);
        expect(result.incoming[0].chatId).toBeUndefined();
        expect(result.outgoing.map((request) => request.characterTextures)).toEqual([layers, undefined]);
    });

    it("asks Orbit how two players stand", async () => {
        const http = {
            get: vi.fn(() =>
                Promise.resolve({
                    data: { relationship: "friends", target: { ringFrom: "nobody", friendsSeeLocation: false } },
                })
            ),
            post: vi.fn(),
            put: vi.fn(),
        };
        const service = new FriendsService("https://orbit.test", "token", http);
        await expect(service.getRelationship("alice", "bob")).resolves.toEqual({
            relationship: "friends",
            target: { ringFrom: "nobody", friendsSeeLocation: false },
        });
        expect(http.get).toHaveBeenCalledWith("https://orbit.test/api/friends/relationship", {
            headers: { Authorization: "token" },
            params: { userUuid: "alice", targetUuid: "bob" },
        });

        const { service: missing } = serviceRejecting(orbitError(404, { error: "player_not_found" }));
        await expect(missing.getRelationship("alice", "nobody")).rejects.toMatchObject({
            code: "player_not_found",
            status: 404,
        });
    });

    it("asks Orbit whether the house rules let a ring through, with every room", async () => {
        const http = { get: vi.fn(() => Promise.resolve({ data: { rings: "off" } })), post: vi.fn(), put: vi.fn() };
        const service = new FriendsService("https://orbit.test", "token", http);
        await expect(service.getRingReach("alice", ["a", "b"])).resolves.toBe("off");
        const [url, config] = http.get.mock.calls[0] as unknown as [string, { params: URLSearchParams }];
        expect(url).toBe("https://orbit.test/api/house-rules/rings");
        expect(config.params.toString()).toBe("actorUuid=alice&playUri=a&playUri=b");
    });

    const card = {
        roomName: "Library",
        worldName: "Bawes",
        universeName: "Nebula",
        setBy: "world",
        rings: "off",
        ringsMembersOf: "",
        friendRequests: null,
        friendRequestsMembersOf: "",
        findByNameOff: false,
        hideRoomName: false,
        elsewhere: null,
    };
    const levels = { ringsBy: "room", friendRequestsBy: null, findByNameBy: null, hideRoomNameBy: null };

    function serviceAnswering(rules: object) {
        const http = { get: vi.fn(() => Promise.resolve({ data: { rules } })), post: vi.fn(), put: vi.fn() };
        return new FriendsService("https://orbit.test", "token", http);
    }

    it("takes the level of each rule from Orbit, and a card from an Orbit that says none", async () => {
        await expect(serviceAnswering({ ...card, ...levels }).getHouseRules("alice", "a")).resolves.toEqual({
            ...card,
            ...levels,
        });
        await expect(serviceAnswering(card).getHouseRules("alice", "a")).resolves.toEqual(card);
    });

    it("leaves a game from before the levels able to read a new Orbit's card", () => {
        // What that game's pusher asks of the answer: the same fields, without the levels, others ignored.
        const before = OrbitHouseRules.omit({
            ringsBy: true,
            friendRequestsBy: true,
            findByNameBy: true,
            hideRoomNameBy: true,
        });
        expect(before.parse({ ...card, ...levels })).toEqual(card);
    });

    it("takes an Orbit from before house rules as having none", async () => {
        // What Orbit's framework answers for a route it does not have.
        const unknownRoute = orbitError(404, "<html>Not found</html>", { "x-powered-by": "Next.js" });
        const old = serviceRejecting(unknownRoute).service;
        await expect(old.getRingReach("alice", ["a"])).resolves.toBe("ok");
        await expect(old.getHouseRules("alice", "a")).resolves.toBeNull();
        // The places route predates house rules, so no 404 says anything about them.
        await expect(old.getPlaces(["a"])).rejects.toBe(unknownRoute);
    });

    it.each([
        ["a proxy's own 404 while Orbit is being redeployed", orbitError(404, "404 page not found")],
        ["a server error", orbitError(500, { error: "boom" })],
    ])("takes %s as a failed lookup about places", async (_, failure) => {
        const { service } = serviceRejecting(failure);
        await expect(service.getRingReach("alice", ["a"])).rejects.toBe(failure);
        await expect(service.getHouseRules("alice", "a")).rejects.toBe(failure);
        await expect(service.getPlaces(["a"])).rejects.toBe(failure);
    });

    it("gives place lookups a time limit", async () => {
        const { service, http } = serviceRejecting(new Error("slow"));
        await expect(service.getPlaces(["a"])).rejects.toThrow("slow");
        await expect(service.getRingReach("alice", ["a"])).rejects.toThrow("slow");
        await expect(service.getHouseRules("alice", "a")).rejects.toThrow("slow");
        const configs = [
            (http.post.mock.calls[0] as unknown[])[2],
            ...http.get.mock.calls.map((call) => (call as unknown[])[1]),
        ];
        expect(configs).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ timeout: 10_000 })));
    });
});

describe("PerSocketRateLimiter", () => {
    it("allows a number of calls per window and socket", () => {
        let now = 0;
        const limiter = new PerSocketRateLimiter<object>(2, 1000, () => now);
        const a = {};
        const b = {};
        expect(limiter.take(a)).toBe(true);
        expect(limiter.take(a)).toBe(true);
        expect(limiter.take(a)).toBe(false);
        expect(limiter.take(b)).toBe(true);
        now = 1001;
        expect(limiter.take(a)).toBe(true);
    });
});
