import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable } from "svelte/store";

vi.mock("../../../src/i18n/i18n-svelte", () => ({ locale: readable("en-US") }));

import { DISCOVER_NOTICE_KEY, readDiscoverNotice } from "../../../src/front/Chat/Bricks/Brick";
import DiscoverNoticeActions from "../../../src/front/Chat/Bricks/DiscoverNoticeActions.svelte";
import DiscoverNoticeText from "../../../src/front/Chat/Bricks/DiscoverNoticeText.svelte";
import { shareRequest, shareWhyRequest } from "../../../src/front/Artifacts/Share/open";

const field = { v: 1, artifact: "sky-harbor", version: 2, reason: "policy_scam", title: "Sky Harbor" };
const content = (notice: unknown) => ({ msgtype: "m.text", body: "x", [DISCOVER_NOTICE_KEY]: notice });
const bot = "@bot_scout:chat.test";

let target: HTMLElement | undefined;
afterEach(() => {
    target?.remove();
    target = undefined;
});
function mount(Component: unknown, props: object): HTMLElement {
    target = document.body.appendChild(document.createElement("div"));
    new (Component as new (options: { target: HTMLElement; props: object }) => unknown)({ target, props });
    return target;
}
const button = (id: string) => target?.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

describe("readDiscoverNotice", () => {
    it("reads a Brick's notice", () => {
        expect(readDiscoverNotice(bot, content(field))).toEqual({
            artifact: "sky-harbor",
            reason: "policy_scam",
            title: "Sky Harbor",
        });
    });

    it("ignores anyone else, an unknown reason and a bad page id", () => {
        expect(readDiscoverNotice("@sara:chat.test", content(field))).toBeUndefined();
        expect(readDiscoverNotice(bot, content({ ...field, reason: "other" }))).toBeUndefined();
        expect(readDiscoverNotice(bot, content({ ...field, artifact: "../x" }))).toBeUndefined();
        expect(readDiscoverNotice(bot, content(undefined))).toBeUndefined();
    });
});

describe("a Brick's Discover notice", () => {
    const notice = { artifact: "sky-harbor", reason: "policy_scam" as const, title: "Sky Harbor" };

    it("draws the words in the reader's language", () => {
        const drawn = mount(DiscoverNoticeText, { notice });
        expect(drawn.textContent?.replace(/\s+/g, " ").trim()).toBe(
            "Sky Harbor isn’t on Discover. It looks like a scam."
        );
    });

    it("Fix it sends those words once, then leaves", async () => {
        const send = vi.fn();
        mount(DiscoverNoticeActions, { notice, send });
        const fix = button("discoverNoticeFix");
        expect(fix?.textContent?.trim()).toBe("Fix it");
        fix?.click();
        fix?.click();
        await tick();
        expect(send.mock.calls).toEqual([["Fix it"]]);
        expect(button("discoverNoticeFix")).toBeNull();
    });

    it("a deleted message offers nothing", () => {
        mount(DiscoverNoticeActions, { notice, send: vi.fn(), deleted: readable(true) });
        expect(target?.querySelector("button")).toBeNull();
    });

    it("offers Remove it for a possible password or key", () => {
        mount(DiscoverNoticeActions, { notice: { ...notice, reason: "secret_found" as const }, send: vi.fn() });
        expect(button("discoverNoticeFix")?.textContent?.trim()).toBe("Remove it");
    });

    it("once something newer was said, only See why is left, and it opens Share on the reason", () => {
        mount(DiscoverNoticeActions, { notice, send: undefined });
        expect(button("discoverNoticeFix")).toBeNull();
        button("discoverNoticeWhy")?.click();
        expect(get(shareRequest)).toBe("sky-harbor");
        expect(get(shareWhyRequest)).toBe("sky-harbor");
    });
});
