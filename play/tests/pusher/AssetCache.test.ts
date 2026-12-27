import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Keep the real pusher Express app, static mounts and FrontController. No back, OIDC, Redis or peer connections.
vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));
vi.mock("stanza/Utils", () => ({ uuid: vi.fn() }));
vi.mock("uWebSockets.js", () => ({ default: { App: () => ({}) } }));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({
    PROMETHEUS_PORT: undefined,
    GRPC_MAX_MESSAGE_SIZE: 0,
    ENABLE_OPENAPI_ENDPOINT: false,
    ALLOWED_CORS_ORIGIN: "*",
    FRONT_ENVIRONMENT_VARIABLES: {},
    GOOGLE_DRIVE_PICKER_CLIENT_ID: undefined,
}));
vi.mock("../../src/pusher/services/AdminService", () => ({
    adminService: { getCapabilities: () => Promise.resolve({}) },
}));
vi.mock("../../src/pusher/services/MetaTagsBuilder", () => ({
    MetaTagsBuilder: class {
        getRedirectUrl() {
            return undefined;
        }
        getMapDetails() {
            return undefined;
        }
        getMeta() {
            return { cardImage: "/image", favIcons: [{ src: "/icon" }] };
        }
    },
}));

describe("pusher cache policy", () => {
    let base: string;
    let assets: string;
    let cleanUp: (() => void) | undefined;

    beforeAll(async () => {
        for (const name of [
            "IoSocket",
            "Authenticate",
            "Map",
            "Prometheus",
            "Debug",
            "Admin",
            "OpenIdProfile",
            "WokaList",
            "Swagger",
            "Ping",
            "CompanionList",
            "User",
            "WokaMine",
            "MatrixRoomArea",
            "LocalScript",
            "Ban",
            "LinkPreview",
            "Artifact",
        ]) {
            const controller = name + "Controller";
            vi.doMock("../../src/pusher/controllers/" + controller, () => ({ [controller]: vi.fn() }));
        }
        vi.doMock("../../src/pusher/services/Meet/startMeetNow", () => ({ startMeetNow: vi.fn() }));
        for (const service of [
            "AdminApi",
            "GlobalErrorHandler",
            "JWTTokenManager",
            "CompanionService",
            "WokaService",
        ]) {
            vi.doMock("../../src/pusher/services/" + service, () => ({}));
        }
        const { default: pusher } = await import("../../src/pusher/app");
        const root = existsSync("dist/public") ? "dist/public" : "public";
        const dir = join(root, "assets");
        mkdirSync(dir, { recursive: true });
        const files = mkdtempSync(join(dir, "cache-test-"));
        writeFileSync(join(files, "index-Bz_0-zzz.js"), "test");
        writeFileSync(join(files, "index.js"), "test");
        writeFileSync(join(files, "style-Bz_0-zzz.css"), "test");
        writeFileSync(join(files, "index-Bz_0-zzz.js.map"), "test");
        writeFileSync(join(files, "app-settings.js"), "test");
        const server = pusher["app"].listen(0, "127.0.0.1");
        cleanUp = () => {
            server.close();
            rmSync(files, { recursive: true });
        };
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing pusher address");
        base = "http://127.0.0.1:" + address.port;
        assets = base + "/assets/" + basename(files);
    });
    afterAll(() => cleanUp?.());

    it.each(["index-Bz_0-zzz.js", "style-Bz_0-zzz.css"])(
        "reuses %s for one year without revalidation",
        async (name) => {
            const file = await fetch(assets + "/" + name);
            expect(await file.text()).toBe("test");
            expect(file.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
        }
    );

    it.each(["index.js", "index-Bz_0-zzz.js.map", "app-settings.js"])(
        "keeps %s on the one-hour policy",
        async (name) => {
            const file = await fetch(assets + "/" + name);
            expect(await file.text()).toBe("test");
            expect(file.headers.get("cache-control")).toBe("public, max-age=3600");
        }
    );

    it("revalidates the HTML reached through the existing index redirect", async () => {
        const page = await fetch(base + "/index.html");
        expect(page.redirected).toBe(true);
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("<html");
        expect(page.headers.get("cache-control")).toBe("no-cache");
    });
});
