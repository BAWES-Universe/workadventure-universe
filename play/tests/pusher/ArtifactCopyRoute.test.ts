import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Application } from "express";
import type * as Service from "../../src/pusher/services/ArtifactsService";

const copy = vi.hoisted(() => vi.fn());
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_URL: undefined, ADMIN_API_TOKEN: undefined }));
vi.mock("../../src/pusher/services/SocketManager", () => ({ socketManager: { isUserInSpace: vi.fn(() => true) } }));
vi.mock("../../src/pusher/middlewares/Authenticated", () => ({ authenticated: vi.fn() }));
vi.mock("../../src/pusher/services/ArtifactsService", async (importOriginal) => {
    const actual = await importOriginal<typeof Service>();
    return { ...actual, artifactsService: { copy } };
});

import { ArtifactController } from "../../src/pusher/controllers/ArtifactController";

const ID = "11111111-1111-4111-8111-111111111111";

type Handler = (req: unknown, res: unknown) => Promise<void>;

/** The handler Express would run: the first one registered for the path. */
function copyHandler(): Handler {
    const handlers = new Map<string, Handler>();
    const app = {
        options: () => undefined,
        get: () => undefined,
        post: (path: string, _middlewares: unknown, handler: Handler) => {
            if (handlers.has(path)) throw new Error("Duplicate route: " + path);
            handlers.set(path, handler);
        },
    };
    new ArtifactController(app as unknown as Application);
    const handler = handlers.get("/artifacts/:id/copy");
    if (!handler) throw new Error("No copy route");
    return handler;
}

async function ask(body: unknown, headers: Record<string, string> = {}, userIdentifier = "uuid-alice") {
    const answer: { status?: number; body?: unknown } = {};
    const res = {
        userIdentifier,
        isLogged: true,
        setHeader: () => undefined,
        status(code: number) {
            answer.status = code;
            return this;
        },
        json(value: unknown) {
            answer.body = value;
            return this;
        },
    };
    const req = {
        params: { id: ID },
        body,
        headers,
        get: (name: string) => headers[name],
        method: "POST",
        originalUrl: "",
    };
    await copyHandler()(req, res);
    return answer;
}

describe("Make a copy from the window", () => {
    beforeEach(() => {
        copy.mockReset().mockResolvedValue({ artifact: { id: "copy" } });
    });

    it("takes the chat it is open from, so a page shared with a chat can be copied by someone in it", async () => {
        const chat = { kind: "nearby", ref: "#bubble-1" };
        const answer = await ask({ chat, version: 2 }, {}, "uuid-chat");

        expect(answer).toEqual({ status: 200, body: { artifact: { id: "copy" } } });
        expect(copy).toHaveBeenCalledWith(
            ID,
            2,
            expect.objectContaining({ person: { signedIn: true, identifier: "uuid-chat" }, chat }),
            true,
            { dnt: false, gpc: false }
        );
    });

    it.each(["dnt", "sec-gpc"])("does not count a copy from a browser that sends %s", async (header) => {
        await ask({ version: 1 }, { [header]: "1" }, `uuid-${header}`);

        expect(copy.mock.calls[0][3]).toBe(false);
        expect(copy.mock.calls[0][4]).toEqual({ dnt: header === "dnt", gpc: header === "sec-gpc" });
    });

    it("passes a Matrix room from a direct chat without granting nearby presence", async () => {
        const chat = { kind: "dm", ref: "!thread:example.test" };
        expect((await ask({ chat, version: 3 })).status).toBe(200);
        expect(copy).toHaveBeenCalledWith(
            ID,
            3,
            expect.objectContaining({ chat, inChat: false }),
            true,
            expect.anything()
        );
    });

    it("refuses anything else in the request", async () => {
        const answer = await ask({ version: 1, viewer: { person: {} } }, {}, "uuid-forger");

        expect(answer.status).toBe(400);
        expect(copy).not.toHaveBeenCalled();
    });
});
