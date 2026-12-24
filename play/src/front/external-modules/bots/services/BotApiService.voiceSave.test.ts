import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FullVoiceProfile } from "../voiceModel";
import { BotApiService } from "./BotApiService";

vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => null, setAuthToken: vi.fn() },
}));
vi.mock("../../../Connection/AxiosUtils", () => ({ axiosToPusher: { get: vi.fn() } }));

const SESSION = `orb_sess_v2_${"c".repeat(64)}`;
const SIGNED_IN = `header.${btoa(JSON.stringify({ accessToken: "access-1" }))}.signature`;
const profile = { expression: "natural" } as unknown as FullVoiceProfile;

function service(): BotApiService {
    const api = new BotApiService();
    api.initialize(SIGNED_IN, "https://orbit.test", "room-1", "https://bots.test");
    vi.spyOn(
        api as unknown as { getAdminApiSessionToken: () => Promise<string> },
        "getAdminApiSessionToken"
    ).mockResolvedValue(SESSION);
    return api;
}

const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The bodies sent to publish, with `statuses` answered in turn. */
function orbit(...statuses: number[]) {
    const published: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
        if (typeof url !== "string" || !url.endsWith("/publish")) return Promise.resolve(answer(200, {}));
        published.push(JSON.parse(init?.body as string));
        return Promise.resolve(answer(statuses[published.length - 1] ?? 200, { error: "refused" }));
    });
    return published;
}

describe("saving a voice names the version the page showed", () => {
    beforeEach(() => vi.restoreAllMocks());
    afterEach(() => vi.restoreAllMocks());

    it("saves without it on an Orbit that refuses the field", async () => {
        const published = orbit(400);
        await service()
            .saveBotVoice("b1", profile, 2)
            .catch(() => undefined);
        expect(published).toEqual([{ basedOn: 2 }, {}]);
    });

    it("never drops it when the voice changed meanwhile", async () => {
        const published = orbit(409);
        await expect(service().saveBotVoice("b1", profile, null)).rejects.toMatchObject({ status: 409 });
        expect(published).toEqual([{ basedOn: null }]);
    });
});
