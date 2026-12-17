import { describe, expect, it } from "vitest";
import { KEY_REFUSED_BUTTONS_FOR_MS, keyRefusedButtonsFresh, readBotKeyRefused } from "../BotKeyRefused";

const BOT_ID = "0b7c1d2e-1111-4222-8333-944455556666";
const BOT_CHAT_ID = `@bot_${BOT_ID}:matrix.bawes.net`;
const FIELD = { kind: "reply", reason: "model_refused", provider: "OpenAI", model: "gpt-6.2-sol", wayOut: true };
const notice = (field: unknown, msgtype = "m.notice") => ({ msgtype, body: "…", "universe.key_refused": field });

describe("readBotKeyRefused", () => {
    it("reads the card a bot's notice carries, with the Brick it is about", () => {
        expect(readBotKeyRefused(BOT_CHAT_ID, notice(FIELD), "Nora")).toEqual({
            ...FIELD,
            botId: BOT_ID,
            botName: "Nora",
        });
    });

    it('takes the bot server\'s word for a provider it has no name for ("Your AI provider") as no name, so the card words it its own way', () => {
        expect(
            readBotKeyRefused(BOT_CHAT_ID, notice({ ...FIELD, provider: "Your AI provider" }), "Nora")?.provider
        ).toBe("");
        expect(readBotKeyRefused(BOT_CHAT_ID, notice({ ...FIELD, provider: "OpenAI" }), "Nora")?.provider).toBe(
            "OpenAI"
        );
    });

    it("reads the notice kind too", () => {
        expect(readBotKeyRefused(BOT_CHAT_ID, notice({ ...FIELD, kind: "notice" }), "Nora")?.kind).toBe("notice");
    });

    it("ignores it from a person, or on anything but a notice", () => {
        expect(readBotKeyRefused("@sara:matrix.bawes.net", notice(FIELD), "Sara")).toBeUndefined();
        expect(readBotKeyRefused(BOT_CHAT_ID, notice(FIELD, "m.text"), "Nora")).toBeUndefined();
        expect(readBotKeyRefused(BOT_CHAT_ID, { msgtype: "m.notice", body: "x" }, "Nora")).toBeUndefined();
    });

    it("ignores a reason or a kind it does not know", () => {
        expect(readBotKeyRefused(BOT_CHAT_ID, notice({ ...FIELD, reason: "money" }), "Nora")).toBeUndefined();
        expect(readBotKeyRefused(BOT_CHAT_ID, notice({ ...FIELD, kind: "banner" }), "Nora")).toBeUndefined();
        expect(readBotKeyRefused(BOT_CHAT_ID, notice(null), "Nora")).toBeUndefined();
    });

    it("keeps only plain names: a link or markup in a provider or model name is dropped", () => {
        const card = readBotKeyRefused(
            BOT_CHAT_ID,
            notice({ ...FIELD, provider: "https://evil.example", model: "<b>x</b>" }),
            "Nora"
        );
        expect(card?.provider).toBe("");
        expect(card?.model).toBe("");
    });

    it("shows the buttons only when the bot server said there is a way out", () => {
        expect(readBotKeyRefused(BOT_CHAT_ID, notice({ ...FIELD, wayOut: "yes" }), "Nora")?.wayOut).toBe(false);
        expect(readBotKeyRefused(BOT_CHAT_ID, notice({ ...FIELD, wayOut: false }), "Nora")?.wayOut).toBe(false);
    });
});

describe("keyRefusedButtonsFresh", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    it("keeps the buttons on a new card, and takes them off after a day", () => {
        expect(keyRefusedButtonsFresh(new Date(now - 60_000), now)).toBe(true);
        expect(keyRefusedButtonsFresh(new Date(now - KEY_REFUSED_BUTTONS_FOR_MS), now)).toBe(true);
        expect(keyRefusedButtonsFresh(new Date(now - KEY_REFUSED_BUTTONS_FOR_MS - 1), now)).toBe(false);
    });
    it("treats a card with no time as new", () => {
        expect(keyRefusedButtonsFresh(undefined, now)).toBe(true);
        expect(keyRefusedButtonsFresh(null, now)).toBe(true);
    });
});
