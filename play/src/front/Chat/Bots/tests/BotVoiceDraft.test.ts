import { describe, expect, it } from "vitest";
import {
    MAX_VOICE_DRAFTS,
    VoiceDraftHistory,
    afterTypedSend,
    applyDraftEvent,
    cardToShow,
    discardDraft,
    editDraft,
    parseBotVoiceDraft,
    sendDraft,
    splitTentativeWord,
    waitingCount,
    type BotVoiceDraft,
    type VoiceDraftEvent,
} from "../BotVoiceDraft";

const ids = { botId: "b-1", botName: "Nora" };
const live = (turnId: string, text: string): VoiceDraftEvent => ({ kind: "live", ...ids, turnId, text });
const final = (turnId: string, text: string): VoiceDraftEvent => ({ kind: "final", ...ids, turnId, text });
const lost = (turnId: string, text: string): VoiceDraftEvent => ({ kind: "lost", ...ids, turnId, text });
const cleared = (turnId: string): VoiceDraftEvent => ({ kind: "cleared", ...ids, turnId });
const draft = (turnId: string, state: BotVoiceDraft["state"], text: string): BotVoiceDraft => ({
    ...ids,
    turnId,
    state,
    text,
});

describe("what a bot says it hears", () => {
    it("is read from the bot's event, with the bot's own name", () => {
        expect(
            parseBotVoiceDraft(
                { botId: "b-1", turnId: "3-1", state: "live", text: "Actually which", reason: "" },
                " Nora "
            )
        ).toEqual({
            kind: "live",
            botId: "b-1",
            botName: "Nora",
            turnId: "3-1",
            text: "Actually which",
        });
        expect(parseBotVoiceDraft({ botId: "b-1", turnId: "3-1", state: "cleared", text: "" }, "Nora")).toEqual({
            kind: "cleared",
            botId: "b-1",
            botName: "Nora",
            turnId: "3-1",
        });
    });

    it("is refused when any part is missing or not one we know", () => {
        const ok = { botId: "b-1", turnId: "3-1", state: "live", text: "hi" };
        expect(parseBotVoiceDraft(undefined, "Nora")).toBeUndefined();
        expect(parseBotVoiceDraft({ ...ok, botId: "" }, "Nora")).toBeUndefined();
        expect(parseBotVoiceDraft({ ...ok, turnId: 3 }, "Nora")).toBeUndefined();
        expect(parseBotVoiceDraft({ ...ok, state: "sent" }, "Nora")).toBeUndefined();
        expect(parseBotVoiceDraft({ ...ok, text: undefined }, "Nora")).toBeUndefined();
        expect(parseBotVoiceDraft({ ...ok, text: "x".repeat(9000) }, "Nora")).toBeUndefined();
    });
});

describe("words filling in while someone talks", () => {
    it("shows each new set of words in place of the last, for one stretch of speech", () => {
        let drafts = applyDraftEvent([], live("1", "Actually")).drafts;
        drafts = applyDraftEvent(drafts, live("1", "Actually which of them")).drafts;
        expect(drafts).toEqual([draft("1", "live", "Actually which of them")]);
    });

    it("sends nothing while it is live", () => {
        expect(applyDraftEvent([], live("1", "Actually")).send).toBeUndefined();
    });

    it("sends one line, and removes the draft, when every word came through", () => {
        const change = applyDraftEvent(
            [draft("1", "live", "Actually which")],
            final("1", "Actually which of them replied")
        );
        expect(change.drafts).toEqual([]);
        expect(change.send).toEqual({ botId: "b-1", turnId: "1", text: "Actually which of them replied" });
    });

    it("clears the draft when there was nothing to keep", () => {
        expect(applyDraftEvent([draft("1", "live", "um")], cleared("1")).drafts).toEqual([]);
    });

    it("keeps drafts of different stretches apart, and a bounded few", () => {
        let drafts: BotVoiceDraft[] = [];
        for (let i = 0; i < MAX_VOICE_DRAFTS + 2; i++) drafts = applyDraftEvent(drafts, live(`t${i}`, "words")).drafts;
        expect(drafts).toHaveLength(MAX_VOICE_DRAFTS);
        expect(drafts[drafts.length - 1].turnId).toBe(`t${MAX_VOICE_DRAFTS + 1}`);
    });
});

describe("a draft they chose to send", () => {
    it("stays until the bot answers, however many stretches come after it", () => {
        const chosen: BotVoiceDraft = { ...draft("chosen", "sending", "send me"), botSpaceUserId: "room_9" };
        let drafts: BotVoiceDraft[] = [chosen];
        for (let i = 0; i < MAX_VOICE_DRAFTS + 2; i++)
            drafts = applyDraftEvent(drafts, { ...ids, kind: "retracted", turnId: `t${i}` }).drafts;
        expect(drafts[0]).toBe(chosen);
        expect(drafts).toHaveLength(MAX_VOICE_DRAFTS + 1);
        const change = applyDraftEvent(drafts, {
            ...ids,
            kind: "confirmed",
            turnId: "chosen",
            botSpaceUserId: "room_9",
        });
        expect(change.send).toMatchObject({ turnId: "chosen", text: "send me" });
    });
});

describe("words that did not come through", () => {
    it("are only offered back: no line is sent for them", () => {
        const change = applyDraftEvent([draft("1", "live", "one two")], lost("1", "one two three"));
        expect(change.drafts).toEqual([draft("1", "lost", "one two three")]);
        expect(change.send).toBeUndefined();
    });

    it("show even when nothing was on screen yet", () => {
        expect(applyDraftEvent([], lost("1", "one two")).drafts).toEqual([draft("1", "lost", "one two")]);
    });

    it("stay lost: late words or a late finish of that stretch do not send or change them", () => {
        const drafts = [draft("1", "lost", "one two")];
        expect(applyDraftEvent(drafts, live("1", "one two three")).drafts).toEqual(drafts);
        const late = applyDraftEvent(drafts, final("1", "one two three four"));
        expect(late.drafts).toEqual(drafts);
        expect(late.send).toBeUndefined();
    });

    it("Send makes their words the person's line, once", () => {
        const change = sendDraft([draft("1", "lost", "one two three")], "1");
        expect(change.send).toEqual({ botId: "b-1", turnId: "1", text: "one two three" });
        expect(change.drafts).toEqual([]);
        expect(sendDraft(change.drafts, "1").send).toBeUndefined();
    });

    it("Discard drops the words and sends nothing", () => {
        expect(discardDraft([draft("1", "lost", "one two"), draft("2", "lost", "other")], "1")).toEqual([
            draft("2", "lost", "other"),
        ]);
    });

    it("Edit hands the words over to the message box and drops the draft", () => {
        expect(editDraft([draft("1", "lost", "one two")], "1")).toEqual({ drafts: [], text: "one two" });
        expect(editDraft([], "1")).toEqual({ drafts: [] });
    });

    it("never send, discard or edit words still being heard", () => {
        const drafts = [draft("1", "live", "one two")];
        expect(sendDraft(drafts, "1").send).toBeUndefined();
        expect(discardDraft(drafts, "1")).toEqual(drafts);
        expect(editDraft(drafts, "1").text).toBeUndefined();
    });

    it("never send blank words", () => {
        expect(sendDraft([draft("1", "lost", "  ")], "1").send).toBeUndefined();
    });
});

describe("a line typed while still talking", () => {
    it.each([true, false])("protects a typed send before or after a retraction (before=%s)", (before) => {
        const event = parseBotVoiceDraft({ ...ids, turnId: "1", state: "retracted" }, ids.botName)!;
        let drafts = applyDraftEvent([], live("1", "mistake")).drafts;
        if (before) drafts = afterTypedSend(drafts);
        drafts = applyDraftEvent(drafts, event).drafts;
        expect(cardToShow(drafts)).toBeUndefined();
        expect(drafts[0].text).toBe("");
        if (!before) drafts = afterTypedSend(drafts);
        drafts = applyDraftEvent(drafts, live("1", "correction")).drafts;
        expect(cardToShow(drafts)).toBeUndefined();
        expect(applyDraftEvent(drafts, final("1", "corrected"))).toEqual({ drafts: [], toComposer: "corrected" });
    });

    it("withdraws even a first preview, then accepts a correction or a terminal clear", () => {
        const drafts = applyDraftEvent([], { ...ids, kind: "retracted", turnId: "1" }).drafts;
        expect(applyDraftEvent(afterTypedSend(drafts), final("1", "new")).toComposer).toBe("new");
        expect(cardToShow(applyDraftEvent(drafts, live("1", "new")).drafts)?.text).toBe("new");
        expect(applyDraftEvent(drafts, final("1", "new")).send?.text).toBe("new");
        expect(applyDraftEvent(drafts, cleared("1"))).toEqual({ drafts: [] });
    });

    it("wins: the words are no longer shown, and go to the message box when the stretch ends, not sent", () => {
        const held = afterTypedSend([draft("1", "live", "Actually which")]);
        expect(held).toEqual([draft("1", "held", "Actually which")]);
        expect(cardToShow(held)).toBeUndefined();
        // They finish talking: the final words go to the message box, and nothing is sent
        const change = applyDraftEvent(held, final("1", "Actually which of them replied"));
        expect(change.drafts).toEqual([]);
        expect(change.toComposer).toBe("Actually which of them replied");
        expect(change.send).toBeUndefined();
    });

    it("keeps the words up to date while the person goes on speaking, and also hands over lost words", () => {
        const held = afterTypedSend([draft("1", "live", "Actually")]);
        expect(applyDraftEvent(held, live("1", "Actually which")).drafts).toEqual([
            draft("1", "held", "Actually which"),
        ]);
        const change = applyDraftEvent(held, lost("1", "Actually which of"));
        expect(change.drafts).toEqual([]);
        expect(change.toComposer).toBe("Actually which of");
    });

    it("drops words that are cleared on purpose, and hands over nothing blank", () => {
        const held = [draft("1", "held", "Actually")];
        expect(applyDraftEvent(held, cleared("1"))).toEqual({ drafts: [] });
        expect(applyDraftEvent(held, final("1", "  ")).toComposer).toBeUndefined();
    });

    it("sends no line when the finished words are blank, and the draft goes", () => {
        const change = applyDraftEvent([draft("1", "live", "one")], final("1", "   "));
        expect(change).toEqual({ drafts: [] });
        expect(applyDraftEvent([], final("1", "")).send).toBeUndefined();
    });

    it("changes nothing when nothing is being said, and leaves words already offered back alone", () => {
        const drafts = [draft("1", "lost", "one two")];
        expect(afterTypedSend(drafts)).toBe(drafts);
        expect(afterTypedSend([])).toEqual([]);
    });

    it("has no Send, Edit or Discard for held words", () => {
        const held = [draft("1", "held", "Actually which")];
        expect(sendDraft(held, "1").send).toBeUndefined();
        expect(editDraft(held, "1").text).toBeUndefined();
        expect(discardDraft(held, "1")).toEqual(held);
    });
});

describe("the one card shown", () => {
    it("is the newest draft that is not held", () => {
        const drafts = [draft("1", "lost", "old"), { ...draft("2", "live", "new"), botId: "b-2", botName: "Max" }];
        expect(cardToShow(drafts)?.turnId).toBe("2");
        expect(cardToShow([draft("1", "lost", "old"), draft("2", "held", "typed over")])?.turnId).toBe("1");
        expect(cardToShow([])).toBeUndefined();
    });
});

describe("the quieter newest word", () => {
    it("splits off the last word", () => {
        expect(splitTentativeWord("Actually which of them replied this week")).toEqual({
            settled: "Actually which of them replied this ",
            tentative: "week",
        });
        expect(splitTentativeWord("Actually")).toEqual({ settled: "", tentative: "Actually" });
        expect(splitTentativeWord("")).toEqual({ settled: "", tentative: "" });
        expect(splitTentativeWord("one two  ")).toEqual({ settled: "one ", tentative: "two" });
    });
});

describe("private review of a spoken line", () => {
    const review = {
        ...ids,
        kind: "review",
        reason: "uncertain",
        turnId: "t",
        text: "Maybe later",
        botSpaceUserId: "room_8",
    } as const;
    const confirmed = { ...ids, kind: "confirmed", turnId: "t", botSpaceUserId: "room_8" } as const;

    it("only accepts known review reasons from the private event", () => {
        const wire = { ...ids, state: "review", turnId: "t", text: "Maybe later" };
        expect(parseBotVoiceDraft({ ...wire, reason: "uncertain" }, "Nora", "room_8")).toEqual(review);
        expect(parseBotVoiceDraft({ ...wire, reason: "unavailable" }, "Nora")?.kind).toBe("review");
        expect(parseBotVoiceDraft({ ...wire, reason: "vendor details" }, "Nora")).toBeUndefined();
    });

    it("requires a Send and the matching private confirmation, once", () => {
        const history = new VoiceDraftHistory();
        const shown = history.apply([], review);
        expect(cardToShow(shown.drafts)).toMatchObject({ state: "review", reason: "uncertain" });
        expect(shown.send).toBeUndefined();
        expect(history.apply(shown.drafts, confirmed).send).toBeUndefined();
        const waiting = sendDraft(shown.drafts, "t");
        expect(waiting.send).toBeUndefined();
        expect(waiting.confirm).toEqual(shown.drafts[0]);
        expect(sendDraft(waiting.drafts, "t").confirm).toBeUndefined();
        expect(history.apply(waiting.drafts, { ...confirmed, botSpaceUserId: "room_9" }).send).toBeUndefined();
        const done = history.apply(waiting.drafts, confirmed);
        expect(done.send).toEqual({ botId: "b-1", turnId: "t", text: review.text });
        expect(history.apply(done.drafts, confirmed).send).toBeUndefined();
        expect(
            history.apply(done.drafts, { ...final("t", review.text), botSpaceUserId: "room_8" }).send
        ).toBeUndefined();
    });

    it.each(["a tap", "nothing yet"])("is offered back when the audio path changed, after %s", (how) => {
        const history = new VoiceDraftHistory();
        const shown = history.apply([], review);
        const drafts = how === "a tap" ? sendDraft(shown.drafts, "t").drafts : shown.drafts;
        const lost = { ...ids, kind: "lost", turnId: "t", text: review.text, botSpaceUserId: "room_8" } as const;
        const back = history.apply(drafts, lost);
        expect(back.send).toBeUndefined();
        expect(cardToShow(back.drafts)).toMatchObject({ state: "lost", text: review.text });
        // Their Send on it is now their own line, and a late confirmation adds no second one
        expect(history.apply(back.drafts, confirmed).send).toBeUndefined();
        expect(sendDraft(back.drafts, "t").send).toEqual({ botId: "b-1", turnId: "t", text: review.text });
    });

    it.each(["edit", "discard"])("prevents late or duplicate events after %s, including a delayed Send", (action) => {
        const history = new VoiceDraftHistory();
        const offered = history.apply([], review);
        const waiting = sendDraft(offered.drafts, "t").drafts;
        const edited = editDraft(waiting, "t");
        expect(edited.text).toBe(review.text);
        const drafts = action === "edit" ? edited.drafts : discardDraft(waiting, "t");
        expect(drafts).toEqual([]);
        for (const event of [live("t", "late"), final("t", "late"), confirmed, review]) {
            expect(history.apply(drafts, { ...event, botSpaceUserId: "room_8" })).toEqual({ drafts: [] });
        }
    });

    it("takes a restarted bot's turns as new, although it numbers them from the start again", () => {
        const history = new VoiceDraftHistory();
        const before = { botSpaceUserId: "room_8" };
        const after = { botSpaceUserId: "room_12" };
        expect(history.apply([], { ...final("1-1", "first words"), ...before }).send?.text).toBe("first words");
        expect(history.apply([], { ...final("1-1", "first words"), ...before }).send).toBeUndefined();
        expect(history.apply([], { ...live("1-1", "new words"), ...after }).drafts).toHaveLength(1);
        expect(history.apply([], { ...final("1-1", "new words"), ...after }).send?.text).toBe("new words");
    });

    it("never lets the restarted bot's turn take the place of words still offered back from before", () => {
        const history = new VoiceDraftHistory();
        const old = history.apply([], { ...lost("1-1", "old words"), botSpaceUserId: "room_8" }).drafts;
        const both = history.apply(old, { ...live("1-1", "new words"), botSpaceUserId: "room_12" }).drafts;
        expect(both.map((d) => d.text)).toEqual(["old words", "new words"]);
    });

    it("holds a turn without a preview when the person types during the check", () => {
        const history = new VoiceDraftHistory();
        const pending = history.apply([], { ...ids, kind: "retracted", turnId: "t" }).drafts;
        expect(cardToShow(pending)).toBeUndefined();
        expect(history.apply(afterTypedSend(pending), final("t", "their words"))).toEqual({
            drafts: [],
            toComposer: "their words",
        });
        expect(history.apply([], final("t", "duplicate")).send).toBeUndefined();
    });

    // Opus read of #2329, M3: the preview stays while the bot decides, quieter, with no new words and no early send
    describe("a preview that is being checked", () => {
        const checking = (turnId: string): VoiceDraftEvent => ({ kind: "checking", ...ids, turnId });

        it("is read from the bot's event, with no words", () => {
            expect(parseBotVoiceDraft({ botId: "b-1", turnId: "t", state: "checking", text: "" }, "Nora")).toEqual({
                kind: "checking",
                botId: "b-1",
                botName: "Nora",
                turnId: "t",
            });
        });

        it("keeps the words that were shown, shows the card, and is not offered for Send, Edit or Discard", () => {
            const history = new VoiceDraftHistory();
            const shown = history.apply([], live("t", "private preview")).drafts;
            const waiting = history.apply(shown, checking("t")).drafts;
            expect(waiting).toEqual([draft("t", "checking", "private preview")]);
            expect(cardToShow(waiting)).toEqual(draft("t", "checking", "private preview"));
            expect(sendDraft(waiting, "t")).toEqual({ drafts: waiting });
            expect(discardDraft(waiting, "t")).toEqual(waiting);
            expect(editDraft(waiting, "t")).toEqual({ drafts: waiting });
        });

        it("is sent only by the final, and a late partial never takes it back to listening", () => {
            const history = new VoiceDraftHistory();
            const waiting = history.apply(history.apply([], live("t", "words")).drafts, checking("t")).drafts;
            expect(history.apply(waiting, live("t", "words again")).drafts).toEqual(waiting);
            expect(history.apply(waiting, final("t", "words")).send).toEqual({
                botId: "b-1",
                turnId: "t",
                text: "words",
            });
            expect(history.apply(waiting, cleared("t")).drafts).toEqual([]);
        });

        it("shows nothing when no preview was shown, and changes nothing for a lost or typed-over stretch", () => {
            const history = new VoiceDraftHistory();
            expect(cardToShow(history.apply([], checking("t")).drafts)).toBeUndefined();
            const lostDrafts = history.apply([], lost("l", "gone")).drafts;
            expect(history.apply(lostDrafts, checking("l")).drafts).toEqual(lostDrafts);
            const held = afterTypedSend([draft("h", "live", "typed over")]);
            expect(history.apply(held, checking("h")).drafts).toEqual(held);
        });

        it("still yields to a line the person types meanwhile: the words go to the message box, nothing is sent", () => {
            const history = new VoiceDraftHistory();
            const waiting = history.apply(history.apply([], live("t", "talking")).drafts, checking("t")).drafts;
            const typed = afterTypedSend(waiting);
            expect(typed[0].state).toBe("held");
            expect(history.apply(typed, final("t", "talking words"))).toEqual({
                drafts: [],
                toComposer: "talking words",
            });
        });
    });
});

describe("lines that wait for a yes", () => {
    const waits = (turnId: string, byVoice: boolean): BotVoiceDraft => ({
        ...draft(turnId, "review", `line ${turnId}`),
        byVoice,
    });

    it("shows the one a spoken yes sends, not just the newest, and counts them all", () => {
        const drafts = [waits("1-1", true), waits("1-2", false)];
        expect(cardToShow(drafts)?.turnId).toBe("1-1");
        expect(waitingCount(drafts, drafts[0])).toBe(2);
    });

    it("still shows newer live words over them", () => {
        expect(cardToShow([waits("1-1", true), draft("1-2", "live", "and then")])?.turnId).toBe("1-2");
    });
});
