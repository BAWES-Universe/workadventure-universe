// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pageReader } from "./api";

const session = vi.hoisted(() => ({
    getEmotionsHeaders: vi.fn<() => Promise<Record<string, string>>>(),
    onIdentityChange: vi.fn<(stop: () => void) => () => void>(),
}));
vi.mock("../external-modules/bots/services/BotApiService", () => ({ botApiService: session }));
vi.mock("../Stores/WokaMenuStore", () => ({ PENDING_ANSWER_TIMEOUT_MS: 6000 }));

const fetchPage = vi.fn<typeof fetch>();
const orbit = "https://orbit.invalid";

describe("Brick page requests", () => {
    beforeEach(() => {
        vi.stubGlobal("fetch", fetchPage);
        session.onIdentityChange.mockReturnValue(vi.fn());
        session.getEmotionsHeaders.mockResolvedValue({ Authorization: "fixture", "X-WA-Auth": "not for Orbit" });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetAllMocks();
    });
    it("sends only the Orbit session and asks again for every visitor read", async () => {
        fetchPage.mockImplementation(() => Promise.resolve(Response.json({ page: null })));
        const read = pageReader(orbit);
        await read("scout");
        await read("scout");
        expect(fetchPage).toHaveBeenCalledTimes(2);
        const [url, options] = fetchPage.mock.calls[0];
        expect((url as URL).href).toBe(orbit + "/api/brick-page?id=scout");
        expect(options?.cache).toBe("no-store");
        expect(options?.headers).toEqual({ Authorization: "fixture", "Content-Type": "application/json" });
    });
    it("writes the selected line id and visibility change without any display text", async () => {
        fetchPage.mockImplementation(() => Promise.resolve(Response.json({ page: null })));
        const read = pageReader(orbit);
        await read("scout", { lineId: "line", hidden: true });
        await read("scout", { visibility: "onlyMe" });
        expect(
            fetchPage.mock.calls.map(([, options]) => [options?.method, JSON.parse(options?.body as string)])
        ).toEqual([
            ["POST", { id: "scout", lineId: "line", hidden: true }],
            ["POST", { id: "scout", visibility: "onlyMe" }],
        ]);
    });
    it("treats an old server as unavailable and permits a retry", async () => {
        fetchPage
            .mockResolvedValueOnce(new Response("", { status: 404 }))
            .mockResolvedValueOnce(Response.json({ page: null }));
        const read = pageReader(orbit);
        await expect(read("scout")).rejects.toThrow();
        await expect(read("scout")).resolves.toBeNull();
    });
    it("never posts after sign-out even if a session answer was on its way", async () => {
        const pending = pageReader(orbit)("scout", { visibility: "visible" });
        session.onIdentityChange.mock.calls[0][0]();
        await expect(pending).rejects.toThrow();
        expect(fetchPage).not.toHaveBeenCalled();
    });
    it("opens nothing for a guest", async () => {
        session.getEmotionsHeaders.mockResolvedValue({});
        await expect(pageReader(orbit)("scout")).rejects.toThrow();
        expect(fetchPage).not.toHaveBeenCalled();
    });
});
