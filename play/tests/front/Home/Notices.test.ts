import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice } from "../../../src/front/Home/Notices";
import { noticesStore, putNoticeAway, sayNotice, sayWhyKeyStopped } from "../../../src/front/Home/Notices";
import { i18nObject } from "../../../src/i18n/i18n-util";
import { loadLocale } from "../../../src/i18n/i18n-util.sync";

const api = vi.hoisted(() => ({ getMyNotices: vi.fn(), dismissMyNotice: vi.fn() }));
vi.mock("../../../src/front/external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../../../src/front/Stores/OrbitAttentionStore", async () => {
    const { readable } = await import("svelte/store");
    return { orbitAttentionCountStore: readable(1) };
});

loadLocale("en-US");
const LL = i18nObject("en-US");
const since = "2026-12-23T12:40:00.000Z";
const key = { kind: "ai-key", id: "k1", name: "My OpenAI", reason: "rejected", ifDown: "stop", since };
const notice = (fix: unknown, more: object = {}) => ({
    id: "n1",
    kind: "x",
    title: "Orbit's title",
    body: "Orbit's words",
    href: "/admin/you/ai-keys",
    fix,
    ...more,
});
/** The notices as they are read from what Orbit answers. */
async function read(...notices: unknown[]): Promise<Notice[]> {
    api.getMyNotices.mockResolvedValue({ notices });
    let last: Notice[] = [];
    const stop = noticesStore.subscribe((value) => (last = value));
    await vi.waitFor(() => expect(last).toHaveLength(notices.length));
    stop();
    return last;
}

beforeEach(() => vi.clearAllMocks());

describe("what a notice says", () => {
    it("names the key that stopped, and what answers meanwhile", async () => {
        const [stopped, covered] = await read(notice(key), notice({ ...key, ifDown: "universe-ai" }));
        expect(sayNotice(LL, "en-US", stopped)).toEqual({
            title: LL.home.fix.keyStopped({ key: "My OpenAI" }),
            hint: LL.home.fix.bricksWait(),
        });
        expect(sayNotice(LL, "en-US", covered).hint).toBe(LL.home.fix.bricksUseUniverse());
    });

    it("says why the key stopped in different words for each reason", async () => {
        const reasons = ["rejected", "credit", "model", "errors", "a reason from later"];
        const said = (await read(...reasons.map((reason) => notice({ ...key, reason })))).map(({ fix }) =>
            fix?.kind === "ai-key" ? sayWhyKeyStopped(LL, "en-US", fix) : undefined
        );
        expect(new Set(said).size).toBe(4);
        expect(said[4]).toBe(said[3]);
    });

    it("names the App that is signed out, and counts several", async () => {
        const lost = (name: string) => ({ connectionId: `c-${name}`, serverId: name, name, kind: "oauth", since });
        const [one, two] = await read(
            notice({ kind: "signin", botId: "b1", bot: "Scout", lost: [lost("GitHub")] }),
            notice({ kind: "signin", botId: "b1", bot: "Scout", lost: [lost("GitHub"), lost("Notion")] })
        );
        expect(sayNotice(LL, "en-US", one).title).toBe(LL.chat.toolSignIn.titleOne({ name: "GitHub" }));
        expect(sayNotice(LL, "en-US", one).hint).toContain("Scout");
        expect(sayNotice(LL, "en-US", two).title).toBe(LL.chat.toolSignIn.titleMany({ count: 2 }));
    });

    it("keeps Orbit's own words where there is nothing to fix here, or a fix it doesn't know", async () => {
        const own = { title: "Orbit's title", hint: "Orbit's words", asWritten: true };
        const notices = await read(notice(null), notice({ kind: "from later" }));
        expect(notices.map((each) => sayNotice(LL, "en-US", each))).toEqual([own, own]);
    });

    it("opens only Orbit's own pages", async () => {
        const [elsewhere] = await read(notice(null, { href: "https://elsewhere.example/admin" }));
        expect(elsewhere.href).toBeNull();
    });
});

describe("putNoticeAway", () => {
    it("asks again what waits, and leaves the list alone when Orbit refuses", async () => {
        api.getMyNotices.mockResolvedValue({ notices: [notice(null)] });
        const stop = noticesStore.subscribe(() => {});
        await vi.waitFor(() => expect(get(noticesStore)).toHaveLength(1));
        const [first] = get(noticesStore);

        api.dismissMyNotice.mockRejectedValueOnce(new Error("no"));
        await expect(putNoticeAway(first)).rejects.toThrow("no");
        expect(get(noticesStore)).toHaveLength(1);

        api.getMyNotices.mockResolvedValue({ notices: [] });
        api.dismissMyNotice.mockResolvedValueOnce(undefined);
        await putNoticeAway(first);
        await vi.waitFor(() => expect(get(noticesStore)).toEqual([]));
        expect(api.dismissMyNotice).toHaveBeenLastCalledWith("n1");
        stop();
    });
});
