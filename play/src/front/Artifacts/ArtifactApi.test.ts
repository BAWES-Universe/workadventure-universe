import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://play.test/" }));
const account = vi.hoisted(() => ({ token: "token-a" }));
vi.mock("../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => account.token } }));
vi.mock("../Enum/EnvironmentVariable", () => ({ ADMIN_URL: undefined }));

import { copyArtifact } from "./ArtifactApi";

describe("copyArtifact", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("joins a request still pending from the same chat, and not one from another", async () => {
        const fetched = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ artifact: { id: "c1" } }))));
        vi.stubGlobal("fetch", fetched);

        await Promise.all([
            copyArtifact("d1", 2, undefined),
            copyArtifact("d1", 2, undefined),
            copyArtifact("d1", 2, { kind: "dm", ref: "!a" }),
            copyArtifact("d1", 2, { kind: "dm", ref: "!a" }),
            copyArtifact("d1", 2, { kind: "nearby", ref: "!a" }),
        ]);

        expect(fetched).toHaveBeenCalledTimes(3);
    });

    it("never joins a request another account made", async () => {
        const fetched = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ artifact: { id: "c1" } }))));
        vi.stubGlobal("fetch", fetched);

        const first = copyArtifact("d1", 2, undefined);
        account.token = "token-b";
        await Promise.all([first, copyArtifact("d1", 2, undefined)]);

        expect(fetched).toHaveBeenCalledTimes(2);
    });
});
