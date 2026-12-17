import { describe, expect, it } from "vitest";
import { get, writable } from "svelte/store";
import { brickSummarySlots, readBrickSummary } from "../BrickSummary";
import { parseBrickCard } from "../Brick";

const me = "@person:matrix.test";
const bot = "@bot_private:matrix.test";
const other = "@bot_other:matrix.test";
const at = Date.parse("2026-12-17T09:00:00.000Z");
const card = { msgtype: "m.text", "universe.brick_usage": { at } };
const mine = new Map([[bot, parseBrickCard({ id: "private", name: "Cloud" })!]]);
const member = (id: string) => ({ id, membership: writable("join") });
const message = (id: string, content: Record<string, unknown> = card, sender = bot) => ({
    id,
    isMyMessage: false,
    isQuotedMessage: false,
    isDeleted: writable(false),
    brickSummary: readBrickSummary(sender, content),
});

describe("the owner's private Brick summary", () => {
    it("accepts the original Brick marker alone and rejects forwarded, carried and nearby copies", () => {
        expect(readBrickSummary(bot, card)).toEqual({ sender: bot, usage: at });
        expect(readBrickSummary(me, card)).toBeUndefined();
        expect(readBrickSummary(bot, { ...card, msgtype: "m.notice" })).toBeUndefined();
        for (const key of ["universe.forwarded", "universe.answered_nearby", "universe.guest_chat"]) {
            expect(readBrickSummary(bot, { ...card, [key]: true })).toBeUndefined();
        }
    });

    it("never treats amounts, extra fields or malformed dates in a message as an instruction to show a balance", () => {
        for (const raw of [
            undefined,
            null,
            [],
            true,
            at,
            { at: -1 },
            { at: NaN },
            { at: Date.now() + 0.5 },
            { at: Number.MAX_VALUE },
            { at, available: 101 },
            { at, category: "apps" },
        ]) {
            expect(readBrickSummary(bot, { ...card, "universe.brick_usage": raw })).toBeUndefined();
        }
    });

    it("requires a direct room and a known owner, rejecting a group, nearby chat, guest and visitor", () => {
        const pair = [member(me), member(bot)];
        const entries = [message("one")];
        expect(get(brickSummarySlots(true, me, pair, mine, entries)).get("one")).toMatchObject({ usage: at });
        expect(get(brickSummarySlots(false, me, pair, mine, entries)).size).toBe(0);
        expect(get(brickSummarySlots(true, me, [...pair, member(other)], mine, entries)).size).toBe(0);
        expect(get(brickSummarySlots(true, null, pair, mine, entries)).size).toBe(0);
        expect(get(brickSummarySlots(true, me, [member(bot)], mine, entries)).size).toBe(0);
        expect(get(brickSummarySlots(true, me, pair, new Map(), entries)).size).toBe(0);
        expect(get(brickSummarySlots(true, me, [member(me), member(other)], mine, entries)).size).toBe(0);
        expect(get(brickSummarySlots(true, me, [member(me), member("guest-brick")], mine, entries)).size).toBe(0);
    });

    it("never displays a different sender's card, a local line, the owner's text or a quoted copy", () => {
        const entries = [
            message("theirs", card, other),
            { ...message("quote"), isQuotedMessage: true },
            { ...message("self"), isMyMessage: true },
            { ...message("greeting"), local: true },
        ];
        const pair = [member(me), member(bot)];
        expect(get(brickSummarySlots(true, me, pair, mine, entries)).size).toBe(0);
        const foreign = "@bot_private:other.test";
        const forced = new Map([[foreign, mine.get(bot)!]]);
        expect(
            get(brickSummarySlots(true, me, [member(me), member(foreign)], forced, [message("one", card, foreign)]))
                .size
        ).toBe(0);
    });

    it("drops a card immediately on redaction or when either party leaves", () => {
        const pair = [member(me), member(bot)];
        const entry = message("one");
        const slots = brickSummarySlots(true, me, pair, mine, [entry]);
        const seen: number[] = [];
        const stop = slots.subscribe((s) => seen.push(s.size));
        pair[0].membership.set("leave");
        pair[0].membership.set("join");
        pair[1].membership.set("leave");
        pair[1].membership.set("join");
        entry.isDeleted.set(true);
        stop();
        expect(seen).toEqual([1, 0, 1, 0, 1, 0]);
    });

    it("refreshes once for the latest valid ask, never for a guess or a made-up category", () => {
        const asked = (category: string) => ({ msgtype: "m.text", "universe.brick_asked": { at, category } });
        const entries = [message("a", asked("apps")), message("b", asked("computer")), message("c", asked("ai"))];
        const slots = get(brickSummarySlots(true, me, [member(me), member(bot)], mine, entries));
        expect(readBrickSummary(bot, asked("apps"))?.asked).toEqual({ at, category: "apps" });
        expect(readBrickSummary(bot, asked("ai"))).toBeUndefined();
        expect([...slots.keys()]).toEqual(["b"]);
        expect(slots.get("b")?.refresh).toBe(true);
    });
});
