import { afterEach, expect, it, vi } from "vitest";
import { BotApiService } from "./BotApiService";

vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => null, setAuthToken: vi.fn() },
}));
vi.mock("../../../Connection/AxiosUtils", () => ({ axiosToPusher: { get: vi.fn() } }));

afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
});

it("reads the owner's real App offers and renames through the existing Brick PATCH without a bot call", async () => {
    const api = new BotApiService();
    const orbit = "https://orbit.test";
    api.initialize("header.e30.signature", orbit, "room-1", "https://bots.test");
    vi.spyOn(
        api as unknown as { getAdminApiSessionToken: () => Promise<string> },
        "getAdminApiSessionToken"
    ).mockResolvedValue("orb_sess_v2_" + "a".repeat(64));
    const json = (value: unknown) =>
        new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
    const request = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(json({ apps: [] }))
        .mockResolvedValueOnce(json({ brick: { id: "a/b", name: "Moonbeam" } }));
    expect(await api.getBrickAppOffers("a/b")).toEqual({ apps: [] });
    expect(request).toHaveBeenCalledWith(
        orbit + "/api/bricks/a%2Fb/apps/offerable",
        expect.objectContaining({ cache: "no-store" })
    );
    expect(await api.changeMyBrick("a/b", { name: "Moonbeam" })).toEqual({ brick: { id: "a/b", name: "Moonbeam" } });
    expect(request).toHaveBeenLastCalledWith(
        orbit + "/api/bricks/a%2Fb",
        expect.objectContaining({ method: "PATCH", body: JSON.stringify({ name: "Moonbeam" }) })
    );
    expect(request).toHaveBeenCalledTimes(2);
});
