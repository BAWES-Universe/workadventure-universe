import { afterEach, describe, expect, it, vi } from "vitest";
import { publishArtifact } from "./ArtifactApi";

vi.mock("../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "token" } }));
vi.mock("../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://play.test/" }));
vi.mock("../Enum/EnvironmentVariable", () => ({ ADMIN_URL: undefined }));

describe("publishing from the window", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("names the version and the browser's time zone", async () => {
        const fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ artifact: {} }) });
        vi.stubGlobal("fetch", fetch);
        await publishArtifact("app", 3, undefined);
        expect(fetch).toHaveBeenCalledOnce();
        expect(JSON.parse((fetch.mock.calls[0][1] as { body: string }).body)).toEqual({
            version: 3,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
    });
});
