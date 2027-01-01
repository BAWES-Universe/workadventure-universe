import { describe, expect, it, vi } from "vitest";
import { BotApiService } from "./BotApiService";

vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => null, setAuthToken: vi.fn() },
}));
vi.mock("../../../Connection/AxiosUtils", () => ({ axiosToPusher: { get: vi.fn() } }));

function pagesApi() {
    const api = new BotApiService();
    const read = vi.spyOn(
        api as unknown as { fetch: (url: string, options: RequestInit) => Promise<Response> },
        "fetch"
    );
    return { api, read };
}

describe("the owner's pages using an App", () => {
    it("reads every batch for the same App and day, without stopping a page", async () => {
        const { api, read } = pagesApi();
        const first = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }));
        const last = { id: "last" };
        read.mockResolvedValueOnce(Response.json({ pages: first, nextCursor: "99:1000" }))
            .mockResolvedValueOnce(Response.json({ pages: [last], nextCursor: null }));
        await expect(api.getAppPages("my/key", "2026-12-30T21:00:00.000Z")).resolves.toEqual({
            pages: [...first, last],
        });
        const url = "/api/me/apps/pages?connectionId=my%2Fkey&since=2026-12-30T21%3A00%3A00.000Z";
        expect(read.mock.calls.map(([path]) => path)).toEqual([url, url + "&cursor=99%3A1000"]);
        expect(read.mock.calls.every(([, options]) => !options.method || options.method === "GET")).toBe(true);
    });

    it("uses older short answers, but cannot tell if a full legacy answer is complete", async () => {
        const { api, read } = pagesApi();
        read.mockResolvedValueOnce(Response.json({ pages: [] }))
            .mockResolvedValueOnce(Response.json({ pages: Array.from({ length: 100 }, (_, i) => ({ id: i })) }));
        await expect(api.getAppPages()).resolves.toEqual({ pages: [] });
        await expect(api.getAppPages()).rejects.toThrow("incomplete");
    });

    it.each([
        { pages: [{}], nextCursor: "one" },
        { pages: [{}], nextCursor: "" },
        { pages: [{}], nextCursor: 5 },
        { pages: [{}] },
        { pages: [], nextCursor: "next" },
        { pages: null },
    ])("does not return a partial list for an invalid continuation %j", async (second) => {
        const { api, read } = pagesApi();
        read.mockResolvedValueOnce(Response.json({ pages: [{ id: "one" }], nextCursor: "one" }))
            .mockResolvedValueOnce(Response.json(second));
        await expect(api.getAppPages()).rejects.toThrow();
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("also follows the cursor across all Apps and discards earlier rows if that read fails", async () => {
        const { api, read } = pagesApi();
        read.mockResolvedValueOnce(Response.json({ pages: [{ id: "a" }], nextCursor: "b" }))
            .mockRejectedValueOnce(new Error("stale cursor"));
        await expect(api.getAppPages()).rejects.toThrow("stale cursor");
        expect(read.mock.calls[1][0]).toBe("/api/me/apps/pages?cursor=b");
    });

    it("sends Stop only to the selected page", async () => {
        const { api, read } = pagesApi();
        read.mockResolvedValueOnce(new Response(null, { status: 204 }));
        await api.stopAppPage("job/name");
        expect(read).toHaveBeenCalledExactlyOnceWith(
            "/api/me/apps/pages/job%2Fname",
            expect.objectContaining({ method: "DELETE" })
        );
    });
});
