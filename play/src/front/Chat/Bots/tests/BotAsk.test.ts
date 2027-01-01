import { describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import { SearchableArrayStore } from "@workadventure/store-utils";
import {
    askGlance,
    BOT_ASK_ANSWER_EVENT,
    askBarFits,
    askPin,
    botAskAnswerContent,
    chatAsks,
    closesSoon,
    endedAsk,
    isWaiting,
    knowsOneAccount,
    nextAskChange,
    readBotAsk,
    readNearbyBotAsk,
    botAskTapJson,
    offeredByVoice,
    shownAskPosition,
    type BotAsk,
} from "../BotAsk";

const BOT_CHAT_ID = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.bawes.net";
const FIELD = {
    v: 1,
    kind: "approval",
    id: "act_1",
    revision: 3,
    title: "Create a Linear issue",
    actsAs: "Sara's Linear",
    lines: [
        { label: "Team", text: "WEB" },
        { label: "Title", text: "Login button does nothing" },
    ],
    options: [
        { id: "approve", label: "Create issue" },
        { id: "approveAndRemember", label: "Create, and allow more WEB issues in this chat" },
        { id: "decline", label: "Don't create" },
    ],
    now: 1_000_000,
    expiresAt: 1_000_000 + 600_000,
    waitMinutes: 10,
};
const notice = (field: unknown) => ({ msgtype: "m.notice", body: "Create a Linear issue?", "universe.ask": field });

describe("a card of a ready-made App's action (Ask, Do, Ignore)", () => {
    it("reads the Brick, its grant of the App and the App's name, and nothing that is not an id", () => {
        const app = { botId: "b1", serverId: "g1", name: "Gmail" };
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, app }), 50_000)?.app).toEqual(app);
        expect(readBotAsk(BOT_CHAT_ID, notice(FIELD), 50_000)?.app).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, app: { ...app, botId: "../x" } }), 0)?.app).toBeUndefined();
        expect(
            readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, app: { botId: "b1", serverId: "g1" } }), 0)?.app
        ).toBeUndefined();
    });
});

describe("which of the Brick's Apps a card is about", () => {
    it("reads the grant, and nothing that is not an id", () => {
        const read = (grant: unknown) => readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, grant }), 0)?.grant;
        expect(read("g1")).toBe("g1");
        for (const bad of [undefined, 7, "", "../x", "a".repeat(65)]) expect(read(bad)).toBeUndefined();
    });
});

describe("readBotAsk", () => {
    it("reads that a payment asks for money", () => {
        const pay = { who: "Ali", amount: "5 KWD" };
        const read = (more: object) => readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, pay: { ...pay, ...more } }), 0)?.pay;
        expect(read({ request: true })).toEqual({ ...pay, request: true });
        expect(read({ request: "yes" })).toEqual(pay);
    });

    it("reads the card a bot's notice carries and counts its time from when this device got it", () => {
        const ask = readBotAsk(BOT_CHAT_ID, notice(FIELD), 50_000);
        expect(ask).toMatchObject({
            id: "act_1",
            revision: 3,
            title: "Create a Linear issue",
            actsAs: "Sara's Linear",
            waitMinutes: 10,
            expiresAt: 50_000 + 600_000,
        });
        expect(ask?.lines).toEqual([
            { label: "Team", text: "WEB" },
            { label: "Title", text: "Login button does nothing" },
        ]);
        expect(ask?.options.map((option) => option.id)).toEqual(["approve", "approveAndRemember", "decline"]);
        expect(ask?.answer).toBeUndefined();
    });

    it("ignores a card from anyone but a bot, outside a notice, or that it does not understand", () => {
        expect(readBotAsk("@sara:matrix.bawes.net", notice(FIELD), 0)).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, { ...notice(FIELD), msgtype: "m.text" }, 0)).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, v: 2 }), 0)).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, kind: "question" }), 0)).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, id: "" }), 0)).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, revision: -1 }), 0)).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, expiresAt: "soon" }), 0)).toBeUndefined();
        expect(
            readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, options: [{ id: "run", label: "Run" }] }), 0)
        ).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, { msgtype: "m.notice", body: "Hello" }, 0)).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, undefined, 0)).toBeUndefined();
    });

    it("reads that a card is drawn open, and nothing else is read as open", () => {
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, unfolded: true }), 0)?.unfolded).toBe(true);
        expect(readBotAsk(BOT_CHAT_ID, notice(FIELD), 0)?.unfolded).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, unfolded: "yes" }), 0)?.unfolded).toBeUndefined();
    });

    it("never offers allow more where the bot asks every time", () => {
        const ask = readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, everyTime: true }), 0);
        expect(ask?.everyTime).toBe(true);
        expect(ask?.options.map((option) => option.id)).toEqual(["approve", "decline"]);
    });

    it("keeps how a card ended, and only opens a web page from a link", () => {
        const ended = readBotAsk(
            BOT_CHAT_ID,
            notice({
                ...FIELD,
                answer: { option: "approve", unknown: true },
                checkAt: { label: "Linear", url: "https://linear.app/team/WEB" },
            }),
            0
        );
        expect(ended?.answer).toEqual({ option: "approve", unknown: true });
        expect(ended?.checkAt).toEqual({ label: "Linear", url: "https://linear.app/team/WEB" });
        const unsafe = readBotAsk(
            BOT_CHAT_ID,
            notice({ ...FIELD, checkAt: { label: "Linear", url: "javascript:alert(1)" } }),
            0
        );
        expect(unsafe?.checkAt).toBeUndefined();
    });

    it("keeps a long card within bounds", () => {
        const lines = Array.from({ length: 40 }, (_, i) => ({ text: `line ${i} ${"x".repeat(5000)}` }));
        const ask = readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, lines }), 0);
        expect(ask?.lines).toHaveLength(20);
        expect(ask?.lines[0].text.length).toBeLessThanOrEqual(2000);
    });
});

describe("when a card waits and when it closes", () => {
    const ask = readBotAsk(BOT_CHAT_ID, notice(FIELD), 0) as BotAsk;

    it("waits until it is answered or its time is up", () => {
        expect(isWaiting(ask, 1000)).toBe(true);
        expect(isWaiting(ask, ask.expiresAt)).toBe(false);
        expect(isWaiting({ ...ask, answer: { closed: true } }, 1000)).toBe(false);
    });

    it("keeps that a card closed because the App was signed in again", () => {
        const read = (answer: unknown) => readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, answer }), 0);
        expect(read({ closed: true, signedInAgain: true })?.answer).toEqual({ closed: true, signedInAgain: true });
        expect(read({ closed: true, signedInAgain: "yes" })?.answer).toEqual({ closed: true });
    });

    it("warns a minute before it closes, once it still waits", () => {
        expect(closesSoon(ask, ask.expiresAt - 61_000)).toBe(false);
        expect(closesSoon(ask, ask.expiresAt - 60_000)).toBe(true);
        expect(closesSoon(ask, ask.expiresAt + 1)).toBe(false);
    });

    it("reads a card nobody answered in time as closed for lack of an answer", () => {
        expect(endedAsk(ask, 1000)).toBe(ask);
        expect(endedAsk(ask, ask.expiresAt + 1).answer).toEqual({ expired: true });
        const answered = { ...ask, answer: { option: "decline" as const } };
        expect(endedAsk(answered, ask.expiresAt + 1)).toBe(answered);
    });

    it("tells when the cards next change by themselves", () => {
        const later = { ...ask, expiresAt: ask.expiresAt + 100_000 };
        expect(nextAskChange([ask, later], 0)).toBe(ask.expiresAt - 60_000);
        expect(nextAskChange([ask, later], ask.expiresAt - 60_000)).toBe(ask.expiresAt);
        expect(nextAskChange([{ ...ask, answer: { closed: true } }], 0)).toBeUndefined();
        expect(nextAskChange([], 0)).toBeUndefined();
    });
});

describe("which waiting card is on show", () => {
    it("is the oldest unless the person paged to another that still waits", () => {
        expect(shownAskPosition(["a", "b", "c"], undefined)).toBe(0);
        expect(shownAskPosition(["a", "b", "c"], "b")).toBe(1);
        // The card paged to ended: back to the oldest, and a card that arrives later does not take its place
        expect(shownAskPosition(["a", "c"], "b")).toBe(0);
        expect(shownAskPosition(["a", "c", "d"], "b")).toBe(0);
        expect(shownAskPosition([], "b")).toBe(0);
    });

    it("shows the newest card a yes answers, unless they paged to another", () => {
        expect(shownAskPosition(["a", "b", "c"], undefined, [true, true, false])).toBe(1);
        expect(shownAskPosition(["a", "b"], undefined, [false, true])).toBe(1);
        expect(shownAskPosition(["a", "b"], "a", [false, true])).toBe(0);
        expect(shownAskPosition(["a", "b"], "gone", [false, false])).toBe(0);
    });
});

describe("a card shown because it was asked aloud", () => {
    it('stays when its "say yes" is taken off, rather than giving way to an older one', () => {
        const at = askPin();
        expect(at(["a", "b"], undefined, [false, true])).toBe(1);
        expect(at(["a", "b"], undefined, [false, false])).toBe(1);
        // Nor to a newer one that only waits for a tap, or when an older card before it ends
        expect(at(["a", "b", "c"], undefined, [false, false, false])).toBe(1);
        expect(at(["b", "c"], undefined, [false, false])).toBe(0);
    });

    it("stays when another still says yes from before", () => {
        const at = askPin();
        expect(at(["a", "b"], undefined, [true, true])).toBe(1);
        expect(at(["a", "b"], undefined, [true, false])).toBe(1);
    });

    it("gives way to a card asked aloud after it, older or newer", () => {
        const at = askPin();
        expect(at(["a", "b"], undefined, [false, true])).toBe(1);
        expect(at(["a", "b"], undefined, [true, true])).toBe(0);
        expect(at(["a", "b"], undefined, [true, false])).toBe(0);
        expect(at(["a", "b", "c"], undefined, [false, false, true])).toBe(2);
    });

    it("takes over again when it is asked aloud again, also from a card the person paged to", () => {
        const unpage = vi.fn();
        const at = askPin(unpage);
        expect(at(["a", "b"], undefined, [true, false], [100, 100])).toBe(0);
        expect(at(["a", "b"], "b", [true, false], [100, 100])).toBe(1);
        expect(unpage).not.toHaveBeenCalled();
        expect(at(["a", "b"], "b", [true, false], [200, 100])).toBe(0);
        expect(unpage).toHaveBeenCalledTimes(1);
        // With the paging forgotten it stays; paged away once more, that holds until it is asked again
        expect(at(["a", "b"], undefined, [true, false], [200, 100])).toBe(0);
        expect(at(["a", "b"], "b", [true, false], [200, 100])).toBe(1);
    });

    it("gives way when it ends, and when the person pages away", () => {
        const ended = askPin();
        ended(["a", "b"], undefined, [false, true]);
        expect(ended(["a"], undefined, [false])).toBe(0);

        const paged = askPin();
        paged(["a", "b", "c"], undefined, [false, true, false]);
        expect(paged(["a", "b", "c"], "c", [false, true, false])).toBe(2);
        // The card paged to ended: the one still asked aloud, not the one they paged away from before
        expect(paged(["a", "b"], "c", [false, false])).toBe(0);
    });
});

describe("when a card in a direct chat offers a spoken yes", () => {
    const card = { sayYes: true, pay: { amount: "5 KWD" }, receivedAt: 100_000 } as Parameters<
        typeof offeredByVoice
    >[0];

    it("only during the call it was written in", () => {
        expect(offeredByVoice(card, 90_000)).toBe(card);
        // No call, or one that began after the card (the bot may have restarted in between)
        for (const since of [undefined, 200_000]) {
            const shown = offeredByVoice(card, since);
            expect(shown.sayYes).toBeUndefined();
            expect(shown.pay).toBeUndefined();
            // The same copy each time, so the card drawn from it keeps its state
            expect(offeredByVoice(card, since)).toBe(shown);
        }
    });

    it("leaves a card in nearby chat as it is", () => {
        const near = { ...card, private: true };
        expect(offeredByVoice(near, undefined)).toBe(near);
    });
});

describe("the slim bar on a phone", () => {
    it("shows only on a chat sheet that does not cover the screen", () => {
        expect(askBarFits(true, "half")).toBe(true);
        expect(askBarFits(true, "peek")).toBe(true);
        expect(askBarFits(true, 0.6)).toBe(true);
        expect(askBarFits(true, "full")).toBe(false);
        expect(askBarFits(true, 0.95)).toBe(false);
        expect(askBarFits(false, "half")).toBe(false);
    });
});

describe("what a phone's small card shows of a card", () => {
    const card = (over: Record<string, unknown>) =>
        ({ lines: [], options: [], ...over } as unknown as Parameters<typeof askGlance>[0]);

    it("says who and how much once, and keeps the rest for See all", () => {
        const pay = { who: "Noor Flowers", amount: "45 KWD" };
        const lines = [
            { label: "Payee", text: "Noor Flowers." },
            { label: "Amount", text: "45 KWD" },
        ];
        expect(askGlance(card({ sayYes: true, pay, lines }))).toEqual({
            pay,
            lines: [],
            more: false,
            essential: true,
        });
        expect(askGlance(card({ sayYes: true, pay, lines: [...lines, { label: "Note", text: "June" }] })).more).toBe(
            true
        );
    });

    it.each(["45 KWD", "45"])("keeps another line that only reads like the amount (Amount %s)", (amount) => {
        const pay = { who: "Noor Flowers", amount: "45 KWD" };
        const said = [
            { label: "To", text: "Noor Flowers" },
            { label: "Amount", text: amount },
            { label: "Currency", text: "KWD" },
        ];
        expect(askGlance(card({ sayYes: true, pay, lines: said })).more).toBe(false);
        for (const other of [
            { label: "Fee", text: "45 KWD" },
            { label: "Tip", text: "45" },
            { label: "Cc", text: "Noor Flowers" },
            { label: "Amount", text: "5 KWD" },
        ]) {
            expect(askGlance(card({ sayYes: true, pay, lines: [...said, other] })).more).toBe(true);
            // With no payee on the pay line, it shows on the small card itself
            const glance = askGlance(card({ sayYes: true, pay: { amount: "45 KWD" }, lines: [...said, other] }));
            expect(glance.lines.map((line) => line.label)).toContain(other.label);
        }
    });

    it("shows the amount and who is named in the lines where the pay line has no payee", () => {
        const glance = askGlance(
            card({
                sayYes: true,
                pay: { amount: "45 KWD" },
                lines: [
                    { label: "Order", text: "A-1" },
                    { label: "Amount", text: "45 KWD" },
                    { label: "Customer email", text: "ali@example.com" },
                ],
            })
        );
        expect(glance.lines).toEqual([
            { label: "Order", text: "A-1", whole: false },
            { label: "Customer email", text: "ali@example.com", whole: true },
        ]);
    });

    it("never leaves out a line that says who or how much, however far down it is", () => {
        const labels = ["Subject", "Body", "Thread", "Format", "To", "Cc", "Bcc", "Unit amount", "Recipient emails"];
        const glance = askGlance(card({ lines: labels.map((label) => ({ label, text: "x" })) }));
        expect(glance.lines.map((line) => line.label)).toEqual(["To", "Cc", "Bcc", "Unit amount", "Recipient emails"]);
        expect(glance.lines.every((line) => line.whole)).toBe(true);
        expect(glance).toMatchObject({ more: true, essential: true });
    });

    it("counts an account line among what can't go unseen", () => {
        const lines = [{ label: "Note", text: "June" }];
        expect(askGlance(card({ lines })).essential).toBe(false);
        expect(askGlance(card({ lines, actsAs: "Linear" })).essential).toBe(true);
    });

    it("starts other cards with their first three lines", () => {
        const lines = ["Team", "Title", "Description", "Priority"].map((label) => ({ label, text: "x" }));
        const glance = askGlance(card({ lines }));
        expect(glance.lines.map((line) => line.label)).toEqual(["Team", "Title", "Description"]);
        expect(glance).toMatchObject({ more: true, essential: false });
    });
});

describe("what a tap sends", () => {
    it("names only the card, its revision and what was tapped", () => {
        expect(BOT_ASK_ANSWER_EVENT).toBe("universe.ask.answer");
        expect(botAskAnswerContent({ id: "act_1", revision: 3 }, { action: "decide", option: "approve" })).toEqual({
            v: 1,
            ask: "act_1",
            revision: 3,
            action: "decide",
            option: "approve",
        });
        expect(botAskAnswerContent({ id: "act_1", revision: 3 }, { action: "moreTime" })).toEqual({
            v: 1,
            ask: "act_1",
            revision: 3,
            action: "moreTime",
        });
    });
});

describe("chatAsks", () => {
    it("lists the cards in the chat, oldest first, and follows the bot server's edits", () => {
        const first = writable<BotAsk | undefined>(readBotAsk(BOT_CHAT_ID, notice(FIELD), 0));
        const second = writable<BotAsk | undefined>(readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, id: "act_2" }), 0));
        const messages = writable([{ id: "m1", ask: first }, { id: "m2" }, { id: "m3", ask: second }]);
        const asks = chatAsks(messages);
        expect(get(asks).map((entry) => [entry.message.id, entry.ask.id])).toEqual([
            ["m1", "act_1"],
            ["m3", "act_2"],
        ]);
        first.set({ ...(get(first) as BotAsk), answer: { closed: true } });
        expect(get(asks)[0].ask.answer).toEqual({ closed: true });
        messages.set([]);
        expect(get(asks)).toEqual([]);
    });

    it("reads nearby chat's message list, which is an array and a store at once", () => {
        // Nearby chat keeps its messages in a SearchableArrayStore. A bare array is read as a list of stores by `derived`,
        // so every message was asked to subscribe and the chat stopped drawing.
        const messages = new SearchableArrayStore<
            string,
            { id: string; ask?: ReturnType<typeof writable<BotAsk | undefined>> }
        >((item) => item.id);
        messages.push({ id: "m1" });
        const asks = chatAsks(messages);
        expect(get(asks)).toEqual([]);
        const card = writable<BotAsk | undefined>(readNearbyBotAsk(JSON.stringify(FIELD), 0));
        messages.push({ id: "m2", ask: card });
        expect(get(asks).map((entry) => [entry.message.id, entry.ask.id])).toEqual([["m2", "act_1"]]);
    });
});

describe("the card a bot shows one person in nearby chat (#1658)", () => {
    it("reads the same card a direct message's notice carries, as theirs alone", () => {
        const ask = readNearbyBotAsk(JSON.stringify(FIELD), 5_000_000);
        expect(ask).toMatchObject({ id: "act_1", revision: 3, title: "Create a Linear issue", private: true });
        // The time is counted from when this device got it
        expect(ask?.expiresAt).toBe(5_000_000 + 600_000);
    });

    it("a card in a direct message is not marked as private", () => {
        expect(readBotAsk(BOT_CHAT_ID, notice(FIELD), 5_000_000)?.private).toBeUndefined();
    });

    it("ignores what is not a card", () => {
        expect(readNearbyBotAsk("not json", 0)).toBeUndefined();
        expect(readNearbyBotAsk("null", 0)).toBeUndefined();
        expect(readNearbyBotAsk(JSON.stringify({ ...FIELD, kind: "question" }), 0)).toBeUndefined();
        expect(readNearbyBotAsk(JSON.stringify({ ...FIELD, options: [] }), 0)).toBeUndefined();
    });

    it("sends a tap as the same words, as JSON", () => {
        expect(JSON.parse(botAskTapJson({ action: "decide", option: "approve" }))).toEqual({
            action: "decide",
            option: "approve",
        });
    });
});

describe("a question card (#1661)", () => {
    const QUESTION = {
        v: 1,
        kind: "question",
        id: "q-1",
        revision: 1,
        title: "What should the launch party sound like?",
        choices: [
            { id: "c1", label: "Upbeat pop", line: "3 tracks, about 3 minutes each" },
            { id: "c2", label: "Lo-fi background" },
        ],
        now: 1_000_000,
        expiresAt: 1_000_000 + 600_000,
        waitMinutes: 10,
    };

    it("reads the question and its choices, with no options and no lines", () => {
        const ask = readBotAsk(BOT_CHAT_ID, notice(QUESTION), 50_000);
        expect(ask).toMatchObject({
            id: "q-1",
            title: "What should the launch party sound like?",
            options: [],
            lines: [],
            expiresAt: 650_000,
        });
        expect(ask?.question).toEqual({
            multiple: false,
            choices: [
                { id: "c1", label: "Upbeat pop", line: "3 tracks, about 3 minutes each" },
                { id: "c2", label: "Lo-fi background" },
            ],
        });
    });

    it("lets more than one choice tick only when the card says so", () => {
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, multiple: true }), 0)?.question?.multiple).toBe(true);
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, multiple: "yes" }), 0)?.question?.multiple).toBe(false);
    });

    it("is not a card with fewer than 2 choices, nor a choice with no name, and keeps at most 8", () => {
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, choices: [QUESTION.choices[0]] }), 0)).toBeUndefined();
        expect(
            readBotAsk(
                BOT_CHAT_ID,
                notice({ ...QUESTION, choices: [QUESTION.choices[0], { id: "c2", label: " " }] }),
                0
            )
        ).toBeUndefined();
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, choices: undefined }), 0)).toBeUndefined();
        const nine = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9"].map((id) => ({
            id,
            label: `Choice ${id}`,
        }));
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, choices: nine }), 0)?.question?.choices).toHaveLength(8);
    });

    it("ignores choices that repeat an id", () => {
        const ask = readBotAsk(
            BOT_CHAT_ID,
            notice({ ...QUESTION, choices: [...QUESTION.choices, { id: "c1", label: "Again" }] }),
            0
        );
        expect(ask?.question?.choices.map((choice) => choice.id)).toEqual(["c1", "c2"]);
    });

    it("reads how it ended: picked, typed, said out loud", () => {
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, answer: { picked: ["c2"] } }), 0)?.answer).toEqual({
            picked: ["c2"],
        });
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, answer: { typed: true } }), 0)?.answer).toEqual({
            typed: true,
        });
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, answer: { spoken: true } }), 0)?.answer).toEqual({
            spoken: true,
        });
        expect(readBotAsk(BOT_CHAT_ID, notice({ ...QUESTION, answer: { picked: [] } }), 0)?.answer).toEqual({});
    });

    it("comes to the person in nearby chat as a private card", () => {
        expect(readNearbyBotAsk(JSON.stringify(QUESTION), 0)).toMatchObject({ id: "q-1", private: true });
    });

    it("sends a pick as only the card, its revision and the ids", () => {
        expect(botAskAnswerContent({ id: "q-1", revision: 1 }, { action: "pick", choices: ["c1", "c2"] })).toEqual({
            v: 1,
            ask: "q-1",
            revision: 1,
            action: "pick",
            choices: ["c1", "c2"],
        });
        expect(JSON.parse(botAskTapJson({ action: "pick", choices: ["c2"] }))).toEqual({
            action: "pick",
            choices: ["c2"],
        });
    });

    it("waits and ends like any card, so the chat pins it and the clock runs", () => {
        const ask = readBotAsk(BOT_CHAT_ID, notice(QUESTION), 0)!;
        expect(isWaiting(ask, 1000)).toBe(true);
        expect(endedAsk(ask, 700_000).answer).toEqual({ expired: true });
    });
});

describe("whether the card's account is the person's only one of its App", () => {
    type Apps = NonNullable<Parameters<typeof knowsOneAccount>[2]>;
    const own = (id: string, name: string, over: Partial<Apps[number]> = {}): Apps[number] => ({
        id,
        name,
        authType: "oauth",
        source: "listed",
        connected: true,
        reconnectRequired: false,
        signInLostAt: null,
        connectedAt: "",
        lendable: false,
        kind: "mcp",
        keyLast4: null,
        keyMode: null,
        bricks: [],
        ...over,
    });
    const held = (serverId = "s1", botId = "bot1") => ({
        bricks: [
            {
                botId,
                botName: "Scout",
                serverId,
                enabled: true,
                settings: {
                    lookUp: "asksFirst",
                    make: "asksFirst",
                    change: "asksFirst",
                    deleteSend: "asksFirst",
                } as const,
            },
        ],
    });
    const card = (over: Record<string, unknown> = {}) =>
        ({ actsAs: "Linear", lines: [], options: [], ...over } as unknown as Parameters<typeof knowsOneAccount>[0]);
    const linear = own("a1", "Linear", held());

    it("is so for one App of that name on this Brick, among other Apps", () => {
        expect(knowsOneAccount(card(), "bot1", [linear, own("a2", "Gmail")])).toBe(true);
    });

    it.each<[string, Apps | undefined]>([
        ["the list is not read", undefined],
        ["the person has no Apps (a team or lent App)", []],
        ["no Brick of theirs holds it", [own("a1", "Linear")]],
        ["another Brick holds it, not this one", [own("a1", "Linear", held("s1", "bot2"))]],
        ["this Brick holds it under another name", [own("a1", "Work", held())]],
        ["they have it twice", [linear, own("a2", "Linear", { source: "ready_made" })]],
        ["a second one has a longer name", [linear, own("a2", "Work Linear")]],
        ["a second one differs only in case and spaces", [linear, own("a2", " LINEAR ")]],
        ["the card's own is a link they named", [own("a1", "Linear", { ...held(), source: "link" })]],
        ["a link they named could be any App", [linear, own("a2", "Tracker", { source: "link" })]],
        ["a name has no letters to compare", [linear, own("a2", "—")]],
        ["a second one has the same logo", [{ ...linear, logo: "/l" }, own("a2", "Issues", { logo: "/l" })]],
        [
            "their second one needs a new sign-in",
            [linear, own("a2", "Linear", { connected: false, reconnectRequired: true })],
        ],
    ])("is not so where %s", (_why, apps) => {
        expect(knowsOneAccount(card(), "bot1", apps)).toBe(false);
    });

    it("does not count a sign-in that was never finished", () => {
        const half = own("a2", "Linear", { source: "ready_made", connected: false });
        expect(knowsOneAccount(card(), "bot1", [linear, half])).toBe(true);
    });

    it("is not so where the Brick or the account is not known", () => {
        expect(knowsOneAccount(card(), undefined, [linear])).toBe(false);
        expect(knowsOneAccount(card({ actsAs: undefined }), "bot1", [linear])).toBe(false);
    });

    it("finds a ready-made App's card by the Brick's own grant", () => {
        const app = { botId: "bot1", serverId: "s1", name: "Linear" };
        expect(knowsOneAccount(card({ app }), undefined, [linear])).toBe(true);
        expect(knowsOneAccount(card({ app: { ...app, serverId: "s9" } }), "bot1", [linear])).toBe(false);
    });

    it("lets the small card stop opening the full one for the account alone", () => {
        expect(askGlance(card()).essential).toBe(true);
        expect(askGlance(card(), true).essential).toBe(false);
        expect(askGlance(card({ lines: [{ label: "To", text: "Noor" }] }), true).essential).toBe(true);
    });
});

describe("a card asked about out loud that only a tap does (paying, deleting)", () => {
    const pay = { who: "Ali", amount: "500 KWD" };
    const read = () => readBotAsk(BOT_CHAT_ID, notice({ ...FIELD, needsTap: true, pay }), 50_000)!;

    it("reads that it needs a tap, with who and how much, and never that a yes answers it", () => {
        expect(read().needsTap).toBe(true);
        expect(read().sayYes).toBeUndefined();
        expect(read().pay).toEqual(pay);
        // Nothing to take off a card that never said a yes answers it, in a call or out of one
        expect(offeredByVoice(read(), undefined).needsTap).toBe(true);
        expect(offeredByVoice(read(), undefined).pay).toEqual(pay);
    });

    it("says who and how much on the phone's small card", () => {
        expect(askGlance(read()).pay).toEqual(pay);
        expect(askGlance(read()).essential).toBe(true);
    });
});
