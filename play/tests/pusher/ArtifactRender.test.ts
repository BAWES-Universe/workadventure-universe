import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactController } from "../../src/pusher/controllers/ArtifactController";
import { authenticated } from "../../src/pusher/middlewares/Authenticated";
import { artifactsService, ArtifactsService } from "../../src/pusher/services/ArtifactsService";

vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_URL: undefined, ADMIN_API_TOKEN: undefined }));
vi.mock("../../src/pusher/services/SocketManager", () => ({ socketManager: { isUserInSpace: vi.fn(() => false) } }));

const id = "11111111-1111-4111-8111-111111111111";
const renderToken = `22222222-2222-4222-8222-222222222222.2.1700000000000.${"a".repeat(43)}.${"b".repeat(43)}`;
const viewer = { person: { signedIn: true, identifier: "test-viewer" }, inChat: false };

function route(path: "render" | "open" | "publish" | "unpublish" | "restore" | "share") {
    const app = { options: vi.fn(), post: vi.fn() };
    new ArtifactController(app as never);
    const [, auth, handle] = app.post.mock.calls.find(([url]) => url === `/artifacts/:id/${path}`) ?? [];
    expect(auth).toEqual([authenticated]);
    return async (
        body: unknown,
        user = "test-viewer",
        appId = id,
        isLogged = true,
        headers: Record<string, string> = {}
    ) => {
        const res = {
            userIdentifier: user,
            isLogged,
            status: vi.fn().mockReturnThis(),
            json: vi.fn(),
            end: vi.fn(),
            setHeader: vi.fn(),
        };
        await handle({ params: { id: appId }, body, headers }, res);
        return res;
    };
}

describe("the pusher vouches for the viewer", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("passes intent for a real window, never the identity from a browser", async () => {
        const open = vi.spyOn(artifactsService, "open").mockResolvedValue({} as never);
        await route("open")({ version: 2, intent: "window", viewer: { person: { identifier: "someone else" } } });
        expect(open).toHaveBeenCalledWith(id, viewer, 2, "window", true, undefined);
    });

    it("forwards one receipt as the signed token's viewer, even when Orbit fails", async () => {
        const render = vi.spyOn(artifactsService, "render").mockRejectedValue(new Error("unavailable"));
        const report = route("render");
        const res = await report({ renderToken });
        expect(render).toHaveBeenCalledTimes(1);
        expect(render).toHaveBeenCalledWith(id, renderToken, viewer, true);
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
        expect(res.status).toHaveBeenCalledWith(204);
        expect(res.end).toHaveBeenCalled();
        expect(res.json).not.toHaveBeenCalled();
        await report({ renderToken }, "guest-token", id, false);
        expect(render).toHaveBeenLastCalledWith(
            id,
            renderToken,
            { person: { signedIn: false, identifier: "guest-token" }, inChat: false },
            true
        );
    });

    it.each([{ dnt: "1" }, { "sec-gpc": "1" }] as Record<string, string>[])(
        "does not call a browser countable when it asks not to be: %o",
        async (headers) => {
            const calls = {
                open: vi.spyOn(artifactsService, "open").mockResolvedValue({} as never),
                render: vi.spyOn(artifactsService, "render").mockResolvedValue(undefined),
                publish: vi.spyOn(artifactsService, "publish").mockResolvedValue({} as never),
                unpublish: vi.spyOn(artifactsService, "unpublish").mockResolvedValue({} as never),
                restore: vi.spyOn(artifactsService, "restore").mockResolvedValue({} as never),
                share: vi.spyOn(artifactsService, "share").mockResolvedValue({} as never),
            };
            const bodies = {
                open: { intent: "window" },
                render: { renderToken },
                publish: {},
                unpublish: {},
                restore: { number: 1 },
                share: { openScope: "link" },
            };
            const paths = Object.keys(calls) as (keyof typeof calls)[];
            await Promise.all(paths.map((path) => route(path)(bodies[path], "test-viewer", id, true, headers)));
            for (const path of paths) {
                const args = calls[path].mock.calls[0] as unknown[];
                // The last word about measuring is the last argument, except before publish's time zone and open's proof
                expect(args[path === "publish" ? 3 : path === "open" ? 4 : args.length - 1], path).toBe(false);
            }
        }
    );

    it("passes the browser's time zone with a publish, and leaves out one that is no sane string", async () => {
        const publish = vi.spyOn(artifactsService, "publish").mockResolvedValue({} as never);
        await route("publish")({ version: 2, timeZone: "Asia/Kuwait" });
        await route("publish")({ version: 2, timeZone: "Asia/Kuwait\r\nX-Other: 1" });
        expect(publish.mock.calls[0]).toEqual([id, 2, viewer, true, "Asia/Kuwait"]);
        expect(publish.mock.calls[1]).toEqual([id, 2, viewer, true, undefined]);
    });

    it("sends the zone to Orbit beside the publish, not in it, so an older Orbit still publishes", async () => {
        const http = { post: vi.fn().mockResolvedValue({ data: {} }), put: vi.fn() };
        const service = new ArtifactsService("https://orbit.test", "service-token", http);
        await service.publish(id, 2, viewer, false, "Asia/Kuwait").catch(() => undefined);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${id}/publish`,
            { viewer, version: 2 },
            { headers: { "X-Time-Zone": "Asia/Kuwait", Authorization: "service-token" } }
        );
    });

    it("drops extra data, invalid tokens, invalid ids and absent identity", async () => {
        const render = vi.spyOn(artifactsService, "render").mockResolvedValue(undefined);
        const report = route("render");
        await report({ renderToken, viewer });
        await report({ renderToken: "bad token" });
        await report({ renderToken: "x".repeat(513) });
        await report({ renderToken }, "test-viewer", "bad");
        await report({ renderToken }, "");
        expect(render).not.toHaveBeenCalled();
    });

    it("caps reports per user without using the budget for opening", async () => {
        const render = vi.spyOn(artifactsService, "render").mockResolvedValue(undefined);
        const open = vi.spyOn(artifactsService, "open").mockResolvedValue({} as never);
        const report = route("render");
        const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
        try {
            await Promise.all(Array.from({ length: 121 }, () => report({ renderToken }, "busy")));
            expect(render).toHaveBeenCalledTimes(120);
            await report({ renderToken }, "other");
            expect(render).toHaveBeenCalledTimes(121);
            await route("open")({}, "busy");
            expect(open).toHaveBeenCalledOnce();
        } finally {
            now.mockRestore();
        }
    });

    it("sends Orbit the receipt and service token without redirect or retry", async () => {
        vi.stubGlobal("AbortSignal", Object.assign(class {}, { timeout: () => new AbortController().signal }));
        const http = { post: vi.fn().mockResolvedValue({ data: "" }), put: vi.fn() };
        const service = new ArtifactsService("https://orbit.test", "service-token", http);
        await service.render(id, renderToken, viewer);
        expect(http.post).toHaveBeenCalledOnce();
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${id}/render`,
            { renderToken, viewer },
            {
                headers: { Authorization: "service-token" },
                maxRedirects: 0,
                signal: expect.objectContaining({ aborted: false }),
            }
        );
    });

    it("tells Orbit it may count a call only when the browser leaves it free to", async () => {
        vi.stubGlobal("AbortSignal", Object.assign(class {}, { timeout: () => new AbortController().signal }));
        const http = {
            post: vi.fn().mockResolvedValue({ data: { artifact: {} } }),
            put: vi.fn().mockResolvedValue({ data: {} }),
        };
        const service = new ArtifactsService("https://orbit.test", "service-token", http);
        await service.render(id, renderToken, viewer, true);
        await service.unpublish(id, viewer, true).catch(() => undefined);
        await service.unpublish(id, viewer).catch(() => undefined);
        const sent = http.post.mock.calls.map((call) => (call[2] as { headers: Record<string, string> }).headers);
        expect(sent).toEqual([
            { "X-Artifact-Privacy": "allowed", Authorization: "service-token" },
            { "X-Artifact-Privacy": "allowed", Authorization: "service-token" },
            { Authorization: "service-token" },
        ]);
    });
});
