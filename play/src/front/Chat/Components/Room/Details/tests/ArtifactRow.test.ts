import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

vi.mock("../../../../../Artifacts/openArtifact", () => ({ openArtifactFromCard: vi.fn() }));

import { loadLocale } from "../../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../../i18n/i18n-svelte";
import ArtifactRow from "../ArtifactRow.svelte";

const AT = "2026-11-20T09:12:00.000Z";
const artifact = (over: Record<string, unknown>) => ({
    id: "a1",
    title: "Launch notes",
    kind: "markdown",
    makerName: "Midas",
    owner: { name: "Sara" },
    version: 5,
    yours: true,
    updatedAt: "2026-11-20T09:40:00.000Z",
    ...over,
});

describe("a row of Your artifacts (Publish round 2)", () => {
    let target: HTMLElement;
    let row: ArtifactRow | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        loadLocale("ar-SA");
    });
    afterEach(() => {
        row?.$destroy();
        row = undefined;
        target.remove();
    });

    async function line(over: Record<string, unknown>, showMaker = true, locale: "en-US" | "ar-SA" = "en-US") {
        setLocale(locale);
        target = document.createElement("div");
        document.body.appendChild(target);
        row = new ArtifactRow({ target, props: { artifact: artifact(over) as never, showMaker } });
        await tick();
        return target.querySelector('[data-testid="chatArtifactLine"]')?.textContent?.replace(/\s+/g, " ").trim();
    }

    it("says who sees it, and never a version number", async () => {
        expect(await line({ openScope: "me" })).toBe("By you with Midas Brick · Just you");
        row?.$destroy();
        target.remove();
        expect(await line({ openScope: "link", published: { version: 5, at: AT }, version: 5 })).toBe(
            "By you with Midas Brick · Published"
        );
        row?.$destroy();
        target.remove();
        expect(await line({ openScope: "link", published: null, followsLatest: true })).toBe(
            "By you with Midas Brick · Every change goes live"
        );
        row?.$destroy();
        target.remove();
        expect(await line({ openScope: "link", published: null, followsLatest: false })).toBe(
            "By you with Midas Brick · Not published"
        );
        row?.$destroy();
        target.remove();
        expect(await line({ openScope: "chat" })).toBe("By you with Midas Brick · People in this chat");
    });

    it("marks the changes that are not published yet", async () => {
        expect(await line({ openScope: "link", published: { version: 3, at: AT }, version: 5 })).toBe(
            "By you with Midas Brick · Published · Unpublished changes"
        );
        expect(target.querySelector(".dot")).not.toBeNull();
    });

    it("says the same in Arabic, with no version number", async () => {
        expect(await line({ openScope: "link", published: { version: 3, at: AT }, version: 5 }, true, "ar-SA")).toBe(
            "منك مع Midas Brick · منشورة · تغييرات غير منشورة"
        );
    });

    it("names whose it is beside the Brick when it is not the reader's", async () => {
        expect(await line({ openScope: "me", yours: false })).toBe("By Sara with Midas Brick · Just you");
        row?.$destroy();
        target.remove();
        // A guest's has no person to name
        expect(await line({ openScope: "me", yours: false, owner: null })).toBe("By Midas Brick · Just you");
    });

    it("keeps a chat's own list as it was: its kind, version and when", async () => {
        const text = await line({ openScope: "link", published: null }, false);
        expect(text).toContain("Document");
        expect(text).toContain("Version 5");
    });
});
