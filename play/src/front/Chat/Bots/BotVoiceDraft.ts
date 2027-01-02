/**
 * What a voice bot hears a person say (#1664), shown to that person only, above their message box.
 *
 * It comes as a private event from the bot while they talk. The words fill in as a live draft. When they pause and
 * the bot accepted their words, their own game sends the words as their chat line (marked as spoken to that bot, so nobody
 * else's bot takes it for a new request). Words that did not all come through (the connection dropped, the limit was
 * reached, the voice stopped) are only offered back: Edit, Send or Discard, and nothing is sent until they choose. A line
 * they type and send while still talking wins: what they were saying is not sent, it is put in the message box for
 * them once the stretch ends (the same as Edit).
 *
 * Everything here is pure so it can be tested without a chat: `applyDraftEvent` and `afterTypedSend` return the next
 * list, and what to send, if anything.
 */

/**
 * live: words filling in. checking: the words are finished and the bot is still checking them (no caret, shown quieter, nothing sent
 * yet; a line typed meanwhile still wins). held: they typed a line meanwhile, so nothing is shown and the words go to the message box
 * when the stretch ends. A review waits for explicit intent. Only its sender can approve a private Send request.
 */
export type VoiceDraftState = "live" | "checking" | "held" | "retracted" | "lost" | "review" | "sending";
type ReviewReason = "uncertain" | "unavailable";

export interface BotVoiceDraft {
    botId: string;
    botName: string;
    /** One stretch of speech: the words of a later one never replace an earlier one. */
    turnId: string;
    state: VoiceDraftState;
    reason?: ReviewReason;
    /** The bot as it is connected now. A restarted bot has a new one, and numbers its turns from the start again. */
    botSpaceUserId?: string;
    /** A review: saying the bot's name and yes sends this one. */
    byVoice?: boolean;
    text: string;
}

/** A line for the person's own game to send as theirs, with the bot and the turn it was spoken to. */
export interface SpokenLine {
    botId: string;
    turnId: string;
    text: string;
}

export type VoiceDraftEvent = { botId: string; botName: string; turnId: string; botSpaceUserId?: string } & (
    | { kind: "live" | "final" | "lost"; text: string }
    | { kind: "review"; text: string; reason: ReviewReason; byVoice?: boolean }
    /** `voice`: they said yes out loud, so nothing was tapped here. */
    | { kind: "confirmed"; voice?: boolean }
    | { kind: "checking" | "retracted" | "cleared" }
);

/** Drafts shown at once: a person is never more than a stretch or two behind, so more is a bot gone wrong. */
export const MAX_VOICE_DRAFTS = 4;
const NAME_MAX = 120;
const ID_MAX = 128;
const TEXT_MAX = 8000;

/** What a bot's event says, or undefined when any part of it is missing or not one we know. */
export function parseBotVoiceDraft(
    value: unknown,
    botName: string,
    botSpaceUserId?: string
): VoiceDraftEvent | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { botId, turnId, state, text, reason, byVoice } = value as Record<string, unknown>;
    if (typeof botId !== "string" || botId === "" || botId.length > ID_MAX) return undefined;
    if (typeof turnId !== "string" || turnId === "" || turnId.length > ID_MAX) return undefined;
    const from = { botId, botName: botName.trim().slice(0, NAME_MAX), turnId, botSpaceUserId };
    if (state === "confirmed") return { kind: state, ...from, ...(reason === "voice" ? { voice: true } : {}) };
    if (state === "cleared" || state === "retracted" || state === "checking") return { kind: state, ...from };
    if (typeof text !== "string" || text.length > TEXT_MAX) return undefined;
    if (state === "review" && (reason === "uncertain" || reason === "unavailable") && text.trim()) {
        return { kind: state, ...from, text, reason, ...(byVoice === true ? { byVoice: true } : {}) };
    }
    if (state !== "live" && state !== "final" && state !== "lost") return undefined;
    return { kind: state, ...from, text };
}

export interface DraftChange {
    drafts: BotVoiceDraft[];
    /** The person's own game sends this as their line. */
    send?: SpokenLine;
    /** Ask the bot to check access again. No words go to the room yet. */
    confirm?: BotVoiceDraft;
    /** Words for the message box, as Edit does: a stretch they typed over is over. */
    toComposer?: string;
}

type Turn = { botId: string; turnId: string; botSpaceUserId?: string };

export const sameTurn = (draft: Turn, event: Turn): boolean =>
    draft.botId === event.botId && draft.turnId === event.turnId && draft.botSpaceUserId === event.botSpaceUserId;

const keyOf = (turn: Turn): string => JSON.stringify([turn.botSpaceUserId, turn.botId, turn.turnId]);

function draftOf(
    event: { botId: string; botName: string; turnId: string; botSpaceUserId?: string; text: string },
    state: VoiceDraftState
): BotVoiceDraft {
    const { botId, botName, turnId, botSpaceUserId, text } = event;
    return { botId, botName, turnId, botSpaceUserId, state, text };
}

/**
 * The oldest make room. One they chose to send is waiting for the bot's yes and is never dropped, nor counted: dropping it
 * would take their Send back. Only their own taps make one, so they stay few.
 */
function capped(drafts: BotVoiceDraft[]): BotVoiceDraft[] {
    let over = drafts.filter((draft) => draft.state !== "sending").length - MAX_VOICE_DRAFTS;
    return over > 0 ? drafts.filter((draft) => draft.state === "sending" || over-- <= 0) : drafts;
}

/**
 * A fresh history per visit. Keep only resolved turns, including after Edit, Discard or eviction. A turn is known by the bot's
 * connection too: after a restart the same ids come again for new words.
 */
export class VoiceDraftHistory {
    private readonly resolved = new Set<string>();

    apply(drafts: BotVoiceDraft[], event: VoiceDraftEvent): DraftChange {
        const key = keyOf(event);
        // A line that waits is drawn again when a spoken yes starts or stops sending it
        const redrawn =
            event.kind === "review" &&
            drafts.some((d) => sameTurn(d, event) && (d.state === "review" || d.state === "sending"));
        // A line they chose to send is offered back when the audio path changed before it could go
        const takenBack = event.kind === "lost" && drafts.some((d) => sameTurn(d, event) && waits(d));
        if (this.resolved.has(key) && event.kind !== "confirmed" && event.kind !== "cleared" && !redrawn && !takenBack)
            return { drafts };
        if (
            event.kind !== "live" &&
            event.kind !== "checking" &&
            event.kind !== "retracted" &&
            event.kind !== "confirmed"
        )
            this.resolved.add(key);
        const change = applyDraftEvent(drafts, event);
        // A late final must not send a held draft whose card fell out of the bounded list: whatever left the list is over.
        for (const draft of drafts) {
            if (!change.drafts.some((d) => sameTurn(d, draft))) this.resolved.add(keyOf(draft));
        }
        return change;
    }
}

/** What an event from a bot does to the drafts shown, and whether it finishes a line to send. */
export function applyDraftEvent(drafts: BotVoiceDraft[], event: VoiceDraftEvent): DraftChange {
    const known = drafts.find((draft) => sameTurn(draft, event));
    if (event.kind === "confirmed") {
        // A tap on Send, or a yes said out loud to the line that waits
        const waiting = known?.state === "sending" || (event.voice === true && known?.state === "review");
        if (!known || !waiting || known.botSpaceUserId !== event.botSpaceUserId || !known.text.trim())
            return { drafts };
        return {
            drafts: drafts.filter((draft) => draft !== known),
            send: { botId: known.botId, turnId: known.turnId, text: known.text },
        };
    }
    if (
        event.kind !== "cleared" &&
        event.kind !== "lost" &&
        (known?.state === "review" || known?.state === "sending")
    ) {
        if (event.kind !== "review" || !!known.byVoice === !!event.byVoice) return { drafts };
        return { drafts: drafts.map((draft) => (draft === known ? { ...draft, byVoice: !!event.byVoice } : draft)) };
    }
    switch (event.kind) {
        case "review": {
            if (known?.state === "held") return held(drafts, known, event.text);
            const review = {
                ...draftOf(event, "review"),
                reason: event.reason,
                ...(event.byVoice ? { byVoice: true } : {}),
            };
            return { drafts: capped([...drafts.filter((draft) => draft !== known), review]) };
        }
        case "retracted": {
            // The preview is gone, the turn is still open. Keep enough to protect a typed line on either side of this event.
            if (known?.state === "lost") return { drafts };
            const hidden = draftOf({ ...event, text: "" }, known?.state === "held" ? "held" : "retracted");
            return { drafts: known ? drafts.map((d) => (d === known ? hidden : d)) : capped([...drafts, hidden]) };
        }
        case "checking": {
            // The words are finished and the bot is deciding: the words already shown stay (no new words come with this), quieter and without
            // a caret. Nothing shown yet, or a stretch that is lost, typed over or waiting for a choice: nothing to keep, so nothing changes.
            if (known?.state === "live" || known?.state === "checking")
                return { drafts: drafts.map((draft) => (draft === known ? { ...draft, state: "checking" } : draft)) };
            return known ? { drafts } : applyDraftEvent(drafts, { ...event, kind: "retracted" });
        }
        case "live":
            // A lost stretch is over: late words do not bring it back
            if (known?.state === "lost") return { drafts };
            // The words are finished: a late partial never takes the card back to listening
            if (known?.state === "checking") return { drafts };
            if (known)
                return {
                    drafts: drafts.map((draft) =>
                        draft === known ? draftOf(event, known.state === "held" ? "held" : "live") : draft
                    ),
                };
            return { drafts: capped([...drafts, draftOf(event, "live")]) };
        case "final":
            // They typed a line meanwhile: these words are not sent, they go to the message box
            if (known?.state === "held") return held(drafts, known, event.text);
            if (known?.state === "lost") return { drafts };
            // Nothing was heard: the draft goes, and no empty line is sent as the person's own
            if (event.text.trim() === "") return { drafts: drafts.filter((draft) => draft !== known) };
            return {
                drafts: drafts.filter((draft) => draft !== known),
                send: { botId: event.botId, turnId: event.turnId, text: event.text },
            };
        case "lost":
            if (known?.state === "held") return held(drafts, known, event.text);
            if (known)
                return {
                    drafts: drafts.map((draft) =>
                        draft === known ? { ...draft, state: "lost", text: event.text } : draft
                    ),
                };
            return { drafts: capped([...drafts, draftOf(event, "lost")]) };
        case "cleared":
            return { drafts: drafts.filter((draft) => draft !== known) };
    }
}

/** A stretch they typed over is over: its words are theirs to edit, never sent by themselves. */
function held(drafts: BotVoiceDraft[], draft: BotVoiceDraft, text: string): DraftChange {
    const words = text.trim();
    return { drafts: drafts.filter((d) => d !== draft), ...(words ? { toComposer: words } : {}) };
}

/** The person typed a line and sent it: any words they are still saying are not sent too, and are no longer shown. */
export function afterTypedSend(drafts: BotVoiceDraft[]): BotVoiceDraft[] {
    const open = (draft: BotVoiceDraft) =>
        draft.state === "live" || draft.state === "checking" || draft.state === "retracted";
    if (!drafts.some(open)) return drafts;
    return drafts.map((draft) => (open(draft) ? { ...draft, state: "held" } : draft));
}

const waits = (draft: BotVoiceDraft): boolean => draft.state === "review" || draft.state === "sending";

/**
 * The one card to show: the newest draft, for the bot that was addressed last. Held words have no card. Of the lines that
 * wait, the one a spoken yes sends comes first.
 */
export function cardToShow(drafts: BotVoiceDraft[]): BotVoiceDraft | undefined {
    for (let i = drafts.length - 1; i >= 0; i--) {
        const newest = drafts[i];
        if (newest.state === "held" || newest.state === "retracted") continue;
        if (!waits(newest)) return newest;
        return [...drafts].reverse().find((d) => d.byVoice && waits(d) && d.botId === newest.botId) ?? newest;
    }
    return undefined;
}

/** How many lines wait for this bot's card. */
export function waitingCount(drafts: BotVoiceDraft[], card: BotVoiceDraft): number {
    return drafts.filter((d) => waits(d) && d.botId === card.botId).length;
}

/** Only the card visible to the person is actionable if two bots use the same turn id. */
export function actionableDraft(drafts: BotVoiceDraft[], turnId: string, botId?: string): BotVoiceDraft | undefined {
    return [...drafts]
        .reverse()
        .find(
            (d) =>
                d.turnId === turnId &&
                (botId === undefined || d.botId === botId) &&
                (d.state === "lost" || d.state === "review" || d.state === "sending")
        );
}

/** Send on a draft that was offered back: its words as the person's line. Nothing else in the list changes. */
export function sendDraft(drafts: BotVoiceDraft[], turnId: string, botId?: string): DraftChange {
    const draft = actionableDraft(drafts, turnId, botId);
    if (!draft || draft.state === "sending" || draft.text.trim() === "") return { drafts };
    if (draft.state === "review") {
        return { drafts: drafts.map((d) => (d === draft ? { ...draft, state: "sending" } : d)), confirm: draft };
    }
    return {
        drafts: drafts.filter((d) => d !== draft),
        send: { botId: draft.botId, turnId: draft.turnId, text: draft.text },
    };
}

/** Discard: the words are gone. A stretch still being heard (live) is not discarded from here. */
export function discardDraft(drafts: BotVoiceDraft[], turnId: string, botId?: string): BotVoiceDraft[] {
    const draft = actionableDraft(drafts, turnId, botId);
    return drafts.filter((d) => d !== draft);
}

/** Edit: the words go to the message box to be changed and sent as typed. Returns the words, and the drafts without them. */
export function editDraft(
    drafts: BotVoiceDraft[],
    turnId: string,
    botId?: string
): { drafts: BotVoiceDraft[]; text?: string } {
    const draft = actionableDraft(drafts, turnId, botId);
    if (!draft) return { drafts };
    return { drafts: drafts.filter((d) => d !== draft), text: draft.text };
}

/** The words of a live draft, split so the newest word can be shown quieter: it is the one the recognizer may still change. */
export function splitTentativeWord(text: string): { settled: string; tentative: string } {
    const trimmed = text.replace(/\s+$/, "");
    const cut = trimmed.search(/\s\S+$/);
    if (cut < 0) return { settled: "", tentative: trimmed };
    return { settled: trimmed.slice(0, cut + 1), tentative: trimmed.slice(cut + 1) };
}
