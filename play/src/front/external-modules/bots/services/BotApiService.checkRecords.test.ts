import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotApiService } from "./BotApiService";

vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => null, setAuthToken: vi.fn() },
}));
vi.mock("../../../Connection/AxiosUtils", () => ({ axiosToPusher: { get: vi.fn() } }));

const ORBIT = "https://orbit.test";
const SESSION = `orb_sess_v2_${"c".repeat(64)}`;

function service(): BotApiService {
    const api = new BotApiService();
    api.initialize("header.e30.signature", ORBIT, "room-1", "https://bots.test");
    vi.spyOn(
        api as unknown as { getAdminApiSessionToken: () => Promise<string> },
        "getAdminApiSessionToken"
    ).mockResolvedValue(SESSION);
    return api;
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("the owner acting on one check item (#2280)", () => {
    beforeEach(() => sessionStorage.clear());
    afterEach(() => vi.restoreAllMocks());

    it("reads and changes one record through the same owner route", async () => {
        const request = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(json({ records: [] }))
            .mockResolvedValueOnce(json({ record: { id: "r" } }));
        const api = service();
        const path = ORBIT + "/api/bricks/brick%2Fid/items/check%2Fid/records";
        expect(await api.getCheckRecords("brick/id", "check/id")).toEqual({ records: [] });
        expect(request).toHaveBeenCalledWith(path, expect.objectContaining({ cache: "no-store" }));
        const change = { recordId: "r", version: 3, runId: "run", lastActionId: null, action: "done" } as const;
        expect(await api.tapCheckRecord("brick/id", "check/id", change)).toEqual({ record: { id: "r" } });
        expect(request).toHaveBeenLastCalledWith(
            path,
            expect.objectContaining({ method: "PATCH", body: JSON.stringify(change) })
        );
    });
});
