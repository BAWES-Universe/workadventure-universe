import { describe, expect, it } from "vitest";
import * as discord from "discord-emoji";
import slack from "emoji-picker-element-data/en/iamcal/data.json";
import github from "emoji-picker-element-data/en/github/data.json";
import joypixels from "emoji-picker-element-data/en/joypixels/data.json";
import rows from "../emojiData.json";
import { fromRows, type EmojiRow } from "../emojiData";

// The names people type between colons must be the ones they know from Discord, Slack and GitHub.
const all = fromRows(rows as unknown as EmojiRow[], { version: Infinity, joins: () => true });
const bare = (emoji: string) => emoji.replace(/\uFE0F/g, "");
const byName = new Map(all.flatMap((emoji) => emoji.names.map((name) => [name, emoji] as const)));
const offered = new Set(all.map((emoji) => bare(emoji.char)));

/** How this list is built from another list's spelling: plain letters, underscores for hyphens. */
const spelled = (name: string) => {
    const plain = name.normalize("NFD").replace(/\p{Diacritic}/gu, "");
    return plain.length > 2 ? plain.replace(/-/g, "_") : plain;
};
const discordNames = Object.values(discord as unknown as Record<string, Record<string, string>>).flatMap((group) =>
    Object.entries(group)
);

describe("emoji names", () => {
    it("gives every name on Discord's list the emoji Discord gives it", () => {
        const wrong = discordNames
            .filter(([, emoji]) => offered.has(bare(emoji)))
            .filter(([name, emoji]) => bare(byName.get(spelled(name))?.char ?? "") !== bare(emoji));
        expect(wrong).toEqual([]);
    });

    it("shows Discord's usual name, not another list's", () => {
        const usual = new Map<string, string>();
        for (const [name, emoji] of discordNames) if (!usual.has(bare(emoji))) usual.set(bare(emoji), spelled(name));
        const different = all.filter((emoji) => {
            const name = usual.get(bare(emoji.char));
            return name !== undefined && emoji.names[0] !== name;
        });
        expect(different.map((emoji) => `${emoji.char} ${emoji.names[0]}`)).toEqual([]);
    });

    it("understands every Slack, GitHub and JoyPixels name of the emoji it offers", () => {
        const countryCode = /^[a-z]{2}$/;
        const unknown = [slack, github, joypixels].flatMap((list) =>
            (list as { emoji: string; shortcodes?: string[] }[])
                .filter((entry) => offered.has(bare(entry.emoji)))
                .flatMap((entry) => entry.shortcodes ?? [])
                .filter((name) => !byName.has(spelled(name)) && !countryCode.test(name))
        );
        expect(unknown).toEqual([]);
    });

    it.each([
        ["poop", "💩"],
        ["shit", "💩"],
        ["hankey", "💩"],
        ["joy", "😂"],
        ["grin", "😁"],
        ["thumbsup", "👍️"],
        ["+1", "👍️"],
        ["-1", "👎️"],
        ["slight_smile", "🙂"],
        ["slightly_smiling_face", "🙂"],
        ["shrug", "🤷"],
        ["flag_kw", "🇰🇼"],
        ["us", "🇺🇸"],
        ["umbrella", "☔️"],
    ])(":%s: is %s", (name, emoji) => {
        expect(bare(byName.get(name)?.char ?? "")).toBe(bare(emoji));
    });

    it("has one emoji per name, a name for every emoji, and no other bare country code", () => {
        const names = all.flatMap((emoji) => emoji.names);
        expect(new Set(names).size).toBe(names.length);
        expect(all.every((emoji) => emoji.names.length > 0)).toBe(true);
        expect(byName.has("kw")).toBe(false);
    });
});

describe("emoji characters", () => {
    it("writes 👍 as the quick reactions do, and keeps the mark where it is needed", () => {
        expect(byName.get("thumbsup")?.char).toBe("👍");
        expect(byName.get("heart")?.char).toBe("❤️");
    });
});
