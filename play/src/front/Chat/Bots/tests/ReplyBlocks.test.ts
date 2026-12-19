import { describe, expect, it } from "vitest";
import { buildCardPictures, buildReplyBlocks } from "@workadventure/shared-utils/src/ReplyCards";
import { lampShortlist } from "@workadventure/shared-utils/src/ReplyCards/fixtures";
import { readCardPictures, readReplyBlocks } from "../ReplyBlocks";

const BOT_CHAT_ID = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.bawes.net";
const PERSON = "@alice:matrix.bawes.net";
const FRESH = { edited: false, redacted: false, direct: true, homeserver: "matrix.bawes.net" };

const built = buildReplyBlocks([{ text: "Three warm lamps." }, { card: lampShortlist }, { text: "Compare them?" }]);
if (!built.ok) throw new Error("fixture does not build");
const content = (extra: Record<string, unknown> = {}) => ({
    msgtype: "m.text",
    body: built.reply.body,
    "universe.blocks": built.reply.blocks,
    ...extra,
});

describe("readReplyBlocks", () => {
    it("reads the cards a bot's reply carries, with the words around them", () => {
        const read = readReplyBlocks(BOT_CHAT_ID, content(), FRESH);
        expect(read?.hasCards).toBe(true);
        expect(read?.segments.map((segment) => Boolean(segment.card))).toEqual([false, true, false]);
        expect(read?.segments.map((segment) => segment.text).join("")).toBe(built.reply.body);
    });

    it("draws nothing from a person, even if the field is well formed (a spoofed sender)", () => {
        expect(readReplyBlocks(PERSON, content(), FRESH)).toBeUndefined();
        // Text that merely starts like a bot's chat ID, or a bot ID on another server, is not a bot's chat ID
        expect(readReplyBlocks(`${BOT_CHAT_ID}\n@alice:matrix.bawes.net`, content(), FRESH)).toBeUndefined();
        expect(readReplyBlocks("@bot_0b7c1d2e:evil.example", content(), FRESH)).toBeUndefined();
        expect(readReplyBlocks(`${BOT_CHAT_ID}.evil.example`, content(), FRESH)).toBeUndefined();
        expect(readReplyBlocks(undefined, content(), FRESH)).toBeUndefined();
        expect(readReplyBlocks(null, content(), FRESH)).toBeUndefined();
    });

    it("reads the server name without regard to case, but not the bot's own part", () => {
        expect(readReplyBlocks(BOT_CHAT_ID, content(), { ...FRESH, homeserver: "Matrix.Bawes.Net" })).toBeDefined();
        expect(
            readReplyBlocks(BOT_CHAT_ID.replace(":matrix.bawes.net", ":MATRIX.bawes.net"), content(), FRESH)
        ).toBeDefined();
        // A server that merely starts the same, or a bot name in capitals, is still refused
        expect(
            readReplyBlocks(BOT_CHAT_ID, content(), { ...FRESH, homeserver: "matrix.bawes.net.evil.example" })
        ).toBeUndefined();
        expect(readReplyBlocks(BOT_CHAT_ID.replace("@bot_", "@BOT_"), content(), FRESH)).toBeUndefined();
    });

    it("draws nothing outside a direct chat, or when the account's server is not known", () => {
        expect(readReplyBlocks(BOT_CHAT_ID, content(), { ...FRESH, direct: false })).toBeUndefined();
        expect(readReplyBlocks(BOT_CHAT_ID, content(), { ...FRESH, homeserver: undefined })).toBeUndefined();
    });

    it("draws nothing on anything but a text reply", () => {
        for (const msgtype of ["m.notice", "m.image", "m.file", "m.emote", undefined]) {
            expect(readReplyBlocks(BOT_CHAT_ID, content({ msgtype }), FRESH)).toBeUndefined();
        }
    });

    it("draws nothing once the message is edited, whatever its field says", () => {
        expect(readReplyBlocks(BOT_CHAT_ID, content(), { ...FRESH, edited: true })).toBeUndefined();
    });

    it("draws nothing from a redacted message", () => {
        expect(readReplyBlocks(BOT_CHAT_ID, content(), { ...FRESH, redacted: true })).toBeUndefined();
        // A redacted event keeps no content at all
        expect(readReplyBlocks(BOT_CHAT_ID, {}, FRESH)).toBeUndefined();
    });

    it("has no cards until a late decryption, then has them", () => {
        // What a not yet decrypted event carries: only its cipher
        const cipher = { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "AwgAEi…", session_id: "x" };
        expect(readReplyBlocks(BOT_CHAT_ID, cipher, FRESH)).toBeUndefined();
        // Read again with the decrypted content
        expect(readReplyBlocks(BOT_CHAT_ID, content(), FRESH)?.hasCards).toBe(true);
    });

    it("shows the body as text when the field does not match it (the body was changed)", () => {
        expect(readReplyBlocks(BOT_CHAT_ID, content({ body: `${built.reply.body} (changed)` }), FRESH)).toBeUndefined();
        expect(readReplyBlocks(BOT_CHAT_ID, content({ body: undefined }), FRESH)).toBeUndefined();
    });

    it("has nothing for a plain reply, or a field that is not cards", () => {
        expect(readReplyBlocks(BOT_CHAT_ID, { msgtype: "m.text", body: "Hi" }, FRESH)).toBeUndefined();
        expect(readReplyBlocks(BOT_CHAT_ID, content({ "universe.blocks": "cards" }), FRESH)).toBeUndefined();
        expect(
            readReplyBlocks(BOT_CHAT_ID, content({ "universe.blocks": { v: 2, segments: [] } }), FRESH)
        ).toBeUndefined();
    });
});

describe("readCardPictures", () => {
    const bareCard = JSON.parse(JSON.stringify(lampShortlist)) as typeof lampShortlist;
    if (bareCard.kind === "shortlist") for (const item of bareCard.items) delete item.picture;
    const first = buildReplyBlocks([{ text: "Three warm lamps." }, { card: bareCard }]);
    if (!first.ok) throw new Error("fixture does not build");
    const firstReply = first.reply;
    const original = { msgtype: "m.text", body: firstReply.body, "universe.blocks": firstReply.blocks };
    const entry = (item: number, media = "mxc://matrix.test/abc") => ({
        segment: 1,
        item,
        picture: { source: "page" as const, media },
    });
    const update = (...entries: ReturnType<typeof entry>[]) => buildCardPictures("$words", entries);
    const state = { redacted: false, direct: true, homeserver: "matrix.bawes.net" };

    it("adds the pictures the Brick's own pictures event names, to items that had none", () => {
        const read = readCardPictures(
            BOT_CHAT_ID,
            BOT_CHAT_ID,
            original,
            update(entry(0), entry(2, "mxc://matrix.test/two")),
            state
        );
        const card = read?.segments.find((segment) => segment.card)?.card;
        expect(card?.kind === "shortlist" && card.items.map((item) => item.picture?.media)).toEqual([
            "mxc://matrix.test/abc",
            undefined,
            "mxc://matrix.test/two",
        ]);
    });

    it("refuses an event from anyone but the sender of the words, and a words message that is not a Brick's own direct reply", () => {
        expect(readCardPictures(BOT_CHAT_ID, PERSON, original, update(entry(0)), state)).toBeUndefined();
        expect(readCardPictures(BOT_CHAT_ID, undefined, original, update(entry(0)), state)).toBeUndefined();
        expect(readCardPictures(BOT_CHAT_ID, `${BOT_CHAT_ID}x`, original, update(entry(0)), state)).toBeUndefined();
        expect(readCardPictures(PERSON, PERSON, original, update(entry(0)), state)).toBeUndefined();
        expect(
            readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, update(entry(0)), { ...state, direct: false })
        ).toBeUndefined();
        expect(
            readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, update(entry(0)), { ...state, redacted: true })
        ).toBeUndefined();
        expect(
            readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, { ...original, msgtype: "m.notice" }, update(entry(0)), state)
        ).toBeUndefined();
    });

    it("refuses anything that is more than adding pictures: a word, a link, a replaced picture, a place that does not exist, a picture from outside", () => {
        // Words in the event itself are never read: the reply keeps its own words
        const withWords = { ...update(entry(0)), body: "other words" };
        expect(
            readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, withWords, state)
                ?.segments.map((segment) => segment.text)
                .join("")
        ).toBe(firstReply.body);
        // Words or links cannot be carried inside an entry: an extra key refuses the event
        const link = { v: 1, pictures: [{ ...entry(0), link: "https://evil.example/x" }] };
        expect(readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, link, state)).toBeUndefined();
        expect(readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, update(entry(7)), state)).toBeUndefined();
        expect(readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, update(entry(0), entry(0)), state)).toBeUndefined();
        expect(
            readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, update(entry(0, "https://evil.example/p.png")), state)
        ).toBeUndefined();
        expect(
            readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, { v: 2, pictures: [entry(0)] }, state)
        ).toBeUndefined();
        expect(readCardPictures(BOT_CHAT_ID, BOT_CHAT_ID, original, undefined, state)).toBeUndefined();
    });
});
