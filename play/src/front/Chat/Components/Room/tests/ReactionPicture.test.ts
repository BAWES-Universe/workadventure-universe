import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";
import { MapStore } from "@workadventure/store-utils";

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { universeEmojis } from "../../../../Components/EmojiPicker/customEmoji";
import type { EmojiOrigin } from "../../../../../common/CustomEmoji";
import type { ChatMessageReaction } from "../../../Connection/ChatConnection";
import Reaction from "../Reaction.svelte";

vi.mock("svelte", async () => ({
    // eslint-disable-next-line svelte/no-svelte-internal
    ...(await import("svelte/internal")),
}));

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});

const release = vi.fn();
let chip: Reaction | undefined;

afterEach(() => {
    chip?.$destroy();
    chip = undefined;
    universeEmojis.set(undefined);
    document.body.replaceChildren();
    release.mockClear();
});

async function draw(...origins: (EmojiOrigin | undefined)[]) {
    universeEmojis.set({ universeId: "here", universeName: "Here", canAdd: false, emojis: [] });
    const users = new MapStore<string, { username: string; emoji?: EmojiOrigin }>();
    origins.forEach((emoji, i) => users.set(`@u${i}:test`, { username: `u${i}`, emoji }));
    const holdPicture = vi.fn((mxc: string) => ({ url: Promise.resolve(`blob:${mxc}`), release }));
    const reaction = { key: ":party:", users, reacted: readable(false), react: vi.fn(), holdPicture };
    const target = document.body.appendChild(document.createElement("div"));
    chip = new Reaction({ target, props: { reaction: reaction as unknown as ChatMessageReaction } });
    await tick();
    await Promise.resolve();
    await tick();
    return { picture: () => target.querySelector("img")?.getAttribute("src"), words: () => target.textContent };
}

const theirs = { id: "p1", universeId: "there", mxc: "mxc://chat.test/party" };

describe("a reaction with another universe's emoji", () => {
    it("is drawn from the copy it carries, and lets it go when the chip does", async () => {
        const drawn = await draw(theirs, { id: "p1", universeId: "there" });
        expect(drawn.picture()).toBe("blob:mxc://chat.test/party");
        chip?.$destroy();
        chip = undefined;
        expect(release).toHaveBeenCalledOnce();
    });

    it("reads as its name when people meant different ones, or no copy came with it", async () => {
        const mixed = await draw(theirs, { id: "p2", universeId: "elsewhere" });
        expect(mixed.picture()).toBeUndefined();
        expect(mixed.words()).toContain(":party:");
        chip?.$destroy();
        const bare = await draw({ id: "p1", universeId: "there" });
        expect(bare.picture()).toBeUndefined();
    });

    it("reads as its name when it was this universe's and is gone, copy or not", async () => {
        const drawn = await draw({ id: "old", universeId: "here", mxc: "mxc://chat.test/old" });
        expect(drawn.picture()).toBeUndefined();
    });
});

describe("who reacted with a universe's own emoji", () => {
    const party = { id: "p1", name: "party", url: "blob:party", animated: false, addedByName: null, canRemove: false };

    it("shows its picture to a mouse resting on the chip, and no tooltip of words", async () => {
        vi.useFakeTimers();
        universeEmojis.set({ universeId: "here", universeName: "Here", canAdd: false, emojis: [party] });
        const users = new MapStore<string, { username: string; emoji?: EmojiOrigin }>();
        users.set("@sara:test", { username: "Sara", emoji: { id: "p1", universeId: "here" } });
        const reaction = { key: ":party:", users, reacted: readable(false), react: vi.fn() };
        const target = document.body.appendChild(document.createElement("div"));
        chip = new Reaction({ target, props: { reaction: reaction as unknown as ChatMessageReaction } });
        const shown = vi.fn();
        const hidden = vi.fn();
        chip.$on("showWho", (event) => shown(event.detail));
        chip.$on("hideWho", hidden);
        await tick();

        const button = target.querySelector("button") as HTMLButtonElement;
        expect(button.getAttribute("title")).toBeNull();
        const mouse = (type: string) =>
            button.dispatchEvent(Object.assign(new MouseEvent(type), { pointerType: "mouse" }));
        mouse("pointerenter");
        vi.advanceTimersByTime(300);
        // The picture is the emoji: the words say only who, and a screen reader still hears the name
        expect(shown).toHaveBeenCalledWith(
            expect.objectContaining({
                text: "Sara reacted",
                picture: { url: "blob:party", alt: ":party:" },
                whileHovered: true,
            })
        );
        expect(button.getAttribute("aria-label")).toBe("Sara reacted with :party:");
        mouse("pointerleave");
        expect(hidden).toHaveBeenCalledOnce();
        vi.useRealTimers();
    });
});
