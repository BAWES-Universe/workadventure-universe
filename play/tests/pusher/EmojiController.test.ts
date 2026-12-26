/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { roomOf, emojis } = vi.hoisted(() => ({
    roomOf: vi.fn(),
    emojis: { list: vi.fn(), add: vi.fn(), picture: vi.fn() },
}));

vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({
    ADMIN_API_URL: "http://orbit.test",
    ADMIN_API_TOKEN: "secret",
}));
vi.mock("../../src/pusher/middlewares/Authenticated", () => ({ authenticated: vi.fn() }));
vi.mock("../../src/pusher/services/SocketManager", () => ({ socketManager: { roomOf } }));
vi.mock("../../src/pusher/services/LinkPreviewService", () => ({
    PerUserRateLimiter: class {
        take() {
            return true;
        }
    },
}));
vi.mock("../../src/pusher/services/EmojiService", () => ({
    EmojiError: class extends Error {
        constructor(public readonly code: string, public readonly status: number) {
            super(code);
        }
    },
    emojiService: emojis,
}));

import { EmojiController } from "../../src/pusher/controllers/EmojiController";
import { EmojiError } from "../../src/pusher/services/EmojiService";

const ROOM = "http://play.test/@/bawes/office/lobby";
const routes: Record<string, (req: any, res: any) => Promise<void>> = {};
const route = (path: string, ...handlers: unknown[]) => {
    routes[path] = handlers[handlers.length - 1] as (req: any, res: any) => Promise<void>;
};
new EmojiController({ get: route, post: route, options: vi.fn() } as any);

function response(userIdentifier: string | undefined = "person-uuid") {
    const res: any = { userIdentifier, isLogged: true, code: 200, body: undefined };
    res.status = (code: number) => ((res.code = code), res);
    res.json = res.send = (body: unknown) => ((res.body = body), res);
    res.type = () => res;
    return res;
}

describe("EmojiController", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        roomOf.mockReturnValue(ROOM);
    });

    it("answers about the room the person is in", async () => {
        emojis.list.mockResolvedValue({ emojis: [] });
        const res = response();
        await routes["/emojis/list"]({ body: { roomUrl: ROOM } }, res);
        expect(roomOf).toHaveBeenCalledWith("person-uuid", ROOM);
        expect(emojis.list).toHaveBeenCalledWith(ROOM, { signedIn: true, identifier: "person-uuid" });
        expect(res.body).toEqual({ emojis: [] });
    });

    it("says nothing about a room the person is not in", async () => {
        roomOf.mockReturnValue(undefined);
        const listed = response();
        await routes["/emojis/list"]({ body: { roomUrl: ROOM } }, listed);
        const added = response();
        await routes["/emojis/add"]({ query: { roomUrl: ROOM, name: "karak" }, body: Buffer.from("x") }, added);
        expect([listed.code, added.code]).toEqual([403, 403]);
        expect(emojis.list).not.toHaveBeenCalled();
        expect(emojis.add).not.toHaveBeenCalled();
    });

    it("adds from the raw picture and passes a refusal on by its code", async () => {
        const picture = Buffer.from("GIF89a");
        const added = response();
        await routes["/emojis/add"]({ query: { roomUrl: ROOM, name: "karak" }, body: picture }, added);
        expect(emojis.add).toHaveBeenCalledWith(ROOM, expect.anything(), "karak", picture);
        expect(added.code).toBe(201);

        emojis.add.mockRejectedValue(new EmojiError("name_taken", 409));
        const taken = response();
        await routes["/emojis/add"]({ query: { roomUrl: ROOM, name: "karak" }, body: picture }, taken);
        expect([taken.code, taken.body]).toEqual([409, { error: "name_taken" }]);

        const empty = response();
        await routes["/emojis/add"]({ query: { roomUrl: ROOM, name: "karak" }, body: {} }, empty);
        expect([empty.code, empty.body]).toEqual([400, { error: "not_a_picture" }]);
    });
});
