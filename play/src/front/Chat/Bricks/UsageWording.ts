import type { TranslationFunctions } from "../../../i18n/i18n-types";
import { apart } from "../../Utils/dateLocale";
import {
    exactDollars,
    PRICE_NOT_KNOWN,
    spentLabel,
    type ActivityAction,
    type LineSay,
    type ReceiptLine,
} from "./Usage";

type Words = TranslationFunctions["chat"]["brick"]["usage"];

/**
 * A receipt's words. Orbit writes them in English and, for a line, says beside them what the line is and its numbers: in another
 * language the page words it from those. Orbit's own words stay for English, and for anything it sends that this page does not know.
 */
export const inOwnWords = (locale: string | undefined): boolean =>
    locale !== undefined && !locale.toLowerCase().startsWith("en");

function lineSubject(say: LineSay, text: Words, locale: string | undefined): string {
    const name = apart(say.name ?? "", locale);
    switch (say.what) {
        case "instant":
            return name ? text.lineInstant({ name }) : text.lineInstantAll();
        case "computer":
            return text.lineComputer();
        case "apps":
            return text.lineApps();
        case "thinking":
            return text.lineThinking({ name });
        case "speaking":
            return text.lineSpeaking();
        case "replies":
            return text.lineReplies();
        case "waiting":
            return text.lineWaiting();
        case "waking":
            return text.lineWaking();
    }
}

export function lineLabel(line: ReceiptLine, text: Words, locale: string | undefined): string {
    const say = line.say;
    if (!say || !inOwnWords(locale)) return line.label;
    let what = lineSubject(say, text, locale);
    if (say.uses) what = text.lineUses({ what, count: say.uses });
    if (say.seconds) {
        what =
            say.seconds >= 3600
                ? text.lineHours({ what, count: Math.round(say.seconds / 3600) })
                : text.lineMinutes({ what, count: Math.max(1, Math.round(say.seconds / 60)) });
    }
    return what;
}

function noteWords(note: NonNullable<LineSay["note"]>, text: Words): string {
    switch (note) {
        case "nothing":
            return text.noteNothing();
        case "own_key":
            return text.noteOwnKey();
        case "universe_ai":
            return text.noteUniverseAi();
        case "price_unknown":
            return text.amountUnavailable();
        case "releasing":
            return text.noteReleasing();
        case "settling":
            return text.noteSettling();
        case "not_counted":
            return text.noteNotCounted();
        case "refund_pending":
            return text.activityRefundPendingNoAmount();
        case "given_back":
            return text.noteGivenBack();
    }
}

/** What a line took: its amount, or the word for why there is none. */
export function lineValue(line: ReceiptLine, text: Words, locale: string | undefined): string {
    const { amountMicros, note, say } = line;
    if (amountMicros !== null) return spentLabel(amountMicros, locale, text.lessThanTenthOfCentInLine());
    if (note === PRICE_NOT_KNOWN) return text.amountUnavailable();
    const own = say && inOwnWords(locale);
    if (own && say.what === "replies" && say.replies !== undefined) return String(say.replies);
    const word = own && say.note ? noteWords(say.note, text) : note;
    // A computer given back: the word for it ("Given back") and what it got back, said the way Orbit says amounts
    const back = note !== null && line.returnedMicros !== null ? exactDollars(line.returnedMicros) : null;
    if (word !== null && back) return `${word} ${apart(back, locale)}`;
    return word ?? text.activityNothingTaken();
}

/** A line with no amount that is not a count: drawn quiet beside the amounts. */
export const quietValue = (line: ReceiptLine): boolean =>
    line.amountMicros === null &&
    (line.say?.what !== "replies" || line.say.note !== undefined) &&
    !/^\d/.test(line.note ?? "");

/** One App's step: "Gmail · didn't work". */
export function actionText(action: ActivityAction, text: Words, locale: string | undefined): string {
    if (!inOwnWords(locale)) return action.text;
    const words = action.label.replace(/[_-]+/g, " ").trim();
    const app = apart(words.charAt(0).toUpperCase() + words.slice(1), locale);
    if (!app) return action.text;
    if (action.outcome === "worked") return text.actionWorked({ app });
    return action.outcome === "failed" ? text.actionFailed({ app }) : text.actionUnknown({ app });
}

/** What Orbit says a step took ("Nothing taken", "Hold being released"), in the reader's language where the words are known. */
export function takenWords(taken: string, text: Words, locale: string | undefined): string {
    if (!inOwnWords(locale)) return taken;
    if (taken === "Nothing taken") return text.activityNothingTaken();
    if (taken === "Hold being released") return text.noteReleasing();
    if (taken === "Hold released") return text.noteReleased();
    return taken;
}
