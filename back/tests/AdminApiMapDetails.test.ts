import { afterEach, describe, expect, it, vi } from "vitest";
import axios from "axios";
import { adminApi } from "../src/Services/AdminApi";

vi.mock("../src/Enum/EnvironmentVariable", () => ({
    ADMIN_API_URL: "http://admin.test/",
    ADMIN_API_TOKEN: "server-token",
}));

describe("asking the admin for a room's map", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("says it is the game server asking, so a members-only room gets its map file and edits are saved", async () => {
        const get = vi.spyOn(axios, "get").mockResolvedValue({ data: { redirectUrl: "http://play.test/_/x" } });

        await adminApi.fetchMapDetails("http://play.test/@/u/w/members-only");

        expect(get).toHaveBeenCalledWith(
            "http://admin.test/api/map",
            expect.objectContaining({
                params: { playUri: "http://play.test/@/u/w/members-only", forGameServer: "1" },
            })
        );
    });
});
