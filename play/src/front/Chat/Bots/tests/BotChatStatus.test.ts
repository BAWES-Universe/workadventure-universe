import { describe, expect, it } from "vitest";
import {
    availabilityFromNote,
    botChatClosed,
    botHeaderState,
    botIdFromChatId,
    followsPresence,
    readBotStatusNote,
} from "../BotChatStatus";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const BOT_CHAT_ID = `@bot_${BOT}:matrix.bawes.net`;

describe("botIdFromChatId", () => {
    it("reads the bot id from a bot's chat ID and nothing else", () => {
        expect(botIdFromChatId(BOT_CHAT_ID)).toBe(BOT);
        expect(botIdFromChatId("@alice:matrix.bawes.net")).toBeUndefined();
        expect(botIdFromChatId("@robot_1:matrix.bawes.net")).toBeUndefined();
        expect(botIdFromChatId(undefined)).toBeUndefined();
    });

    it("takes a bot ID only on the game's own Matrix server", () => {
        expect(botIdFromChatId(BOT_CHAT_ID, "matrix.bawes.net")).toBe(BOT);
        expect(botIdFromChatId(BOT_CHAT_ID, "Matrix.Bawes.Net")).toBe(BOT);
        // A federated server can name a user bot_..., but it is never one of ours
        expect(botIdFromChatId(`@bot_${BOT}:external.example`, "matrix.bawes.net")).toBeUndefined();
        expect(botIdFromChatId(`@bot_${BOT}:matrix.bawes.net.evil.example`, "matrix.bawes.net")).toBeUndefined();
        expect(botIdFromChatId(`@bot_${BOT}:matrix.bawes.net:8448`, "matrix.bawes.net")).toBeUndefined();
        // A game page with no Matrix server set takes nobody for a bot
        expect(botIdFromChatId(BOT_CHAT_ID, null)).toBeUndefined();
    });

    it("reads the server from the page's settings", () => {
        const page = window as unknown as { env?: { MATRIX_DOMAIN?: string } };
        const before = page.env;
        try {
            page.env = { MATRIX_DOMAIN: "matrix.bawes.net" };
            expect(botIdFromChatId(BOT_CHAT_ID)).toBe(BOT);
            expect(botIdFromChatId(`@bot_${BOT}:external.example`)).toBeUndefined();
            expect(
                readBotStatusNote(`@bot_${BOT}:external.example`, {
                    msgtype: "m.notice",
                    body: "x",
                    "universe.bot_status": { state: "resting", title: "Resting", text: "x" },
                })
            ).toBeUndefined();
            page.env = {};
            expect(botIdFromChatId(BOT_CHAT_ID)).toBeUndefined();
        } finally {
            page.env = before;
        }
    });
});

describe("readBotStatusNote", () => {
    const note = { state: "resting", title: "Resting", text: "The bot's owner turned it off for now." };

    it("reads a bot's status notice", () => {
        expect(readBotStatusNote(BOT_CHAT_ID, { msgtype: "m.notice", body: "x", "universe.bot_status": note })).toEqual(
            note
        );
    });

    it("reads the 'Cut off' note of an answer whose server went away after paid work began (a note about one message, like trouble)", () => {
        const cut = { state: "unsure", title: "Cut off", text: "Guide was cut off while answering." };
        expect(readBotStatusNote(BOT_CHAT_ID, { msgtype: "m.notice", body: "x", "universe.bot_status": cut })).toEqual(
            cut
        );
        expect(availabilityFromNote("unsure")).toBeUndefined();
    });

    it("ignores the same content from a person, as text, or with an unknown state", () => {
        expect(
            readBotStatusNote("@alice:matrix.bawes.net", { msgtype: "m.notice", "universe.bot_status": note })
        ).toBeUndefined();
        expect(readBotStatusNote(BOT_CHAT_ID, { msgtype: "m.text", "universe.bot_status": note })).toBeUndefined();
        expect(
            readBotStatusNote(BOT_CHAT_ID, { msgtype: "m.notice", "universe.bot_status": { ...note, state: "hacked" } })
        ).toBeUndefined();
        expect(readBotStatusNote(BOT_CHAT_ID, { msgtype: "m.notice", body: "plain notice" })).toBeUndefined();
    });
});

describe("availabilityFromNote", () => {
    it("reads the bot's state from notes about the bot, not from notes about one message or one person", () => {
        expect(availabilityFromNote("resting")).toBe("resting");
        expect(availabilityFromNote("unready")).toBe("unready");
        expect(availabilityFromNote("gone")).toBe("gone");
        expect(availabilityFromNote("trouble")).toBeUndefined();
        expect(availabilityFromNote("unsure")).toBeUndefined();
        expect(availabilityFromNote("no_access")).toBeUndefined();
    });
});

describe("followsPresence", () => {
    it("follows people's presence, never a bot's", () => {
        expect(followsPresence("@alice:matrix.bawes.net")).toBe(true);
        expect(followsPresence(undefined)).toBe(true);
        expect(followsPresence(BOT_CHAT_ID)).toBe(false);
    });
});

describe("botChatClosed", () => {
    it("closes a chat only for a bot the bot server says is gone", () => {
        expect(botChatClosed("gone")).toBe(true);
        // A bot that declined the invite because it rests, or is not ready, or the person had no access: not deleted.
        for (const state of ["online", "resting", "unready", undefined] as const) {
            expect(botChatClosed(state)).toBe(false);
        }
    });
});

describe("botHeaderState", () => {
    it("shows the bot's state, and stays quiet under a 'Can't chat' note unless the bot is gone", () => {
        expect(botHeaderState("online", undefined)).toBe("online");
        expect(botHeaderState("resting", "resting")).toBe("resting");
        expect(botHeaderState("online", "no_access")).toBeUndefined();
        expect(botHeaderState(undefined, "no_access")).toBeUndefined();
        expect(botHeaderState("gone", "no_access")).toBe("gone");
    });
});
