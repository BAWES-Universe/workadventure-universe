import type { TranslationFunctions } from "../../../i18n/i18n-types";
import { apart, isRightToLeft } from "../../Utils/dateLocale";
import {
    exactDollars,
    PRICE_NOT_KNOWN,
    spentLabel,
    type ActivityAction,
    type LineSay,
    type NoteSay,
    type ReceiptLine,
    type StopSay,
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

function lineNoteWords(note: NonNullable<LineSay["note"]>, text: Words): string {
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
    const word = own && say.note ? lineNoteWords(say.note, text) : note;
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
    if (action.outcome === "failed") return text.actionFailed({ app });
    return action.search ? text.actionUnknownSearch({ app }) : text.actionUnknown({ app });
}

/** What Orbit says a step took ("Nothing taken", "Hold being released"), in the reader's language where the words are known. */
export function takenWords(taken: string, text: Words, locale: string | undefined): string {
    if (!inOwnWords(locale)) return taken;
    if (taken === "Nothing taken") return text.activityNothingTaken();
    if (taken === "Hold being released") return text.noteReleasing();
    if (taken === "Hold released") return text.noteReleased();
    return taken;
}

/** A stopped headline: what stopped it, and that its time came back when it did. */
export function stopWords(say: StopSay, text: Words): string {
    switch (say.stoppedBy) {
        case "rule":
            return text.stoppedRule();
        case "allowance":
            return text.stoppedAllowance();
        case "person":
            return text.stoppedPerson();
        case "pool":
            return say.givenBack ? text.stoppedPoolGivenBack() : text.stoppedPool();
        case "updated":
            return say.givenBack ? text.stoppedUpdatedGivenBack() : text.stoppedUpdated();
    }
}

function sentence(say: NoteSay, text: Words, locale: string | undefined): string {
    const amount = spentLabel(say.micros ?? 0, locale, text.lessThanTenthOfCentInLine());
    const list = (names: string[]) =>
        names.map((name) => apart(name, locale)).join(isRightToLeft(locale) ? "، " : ", ");
    const app = list(say.apps);
    switch (say.s) {
        case "unreachable_service":
            return text.saidUnreachableService();
        case "reached":
            return text.saidReached();
        case "computer_refund_pending":
            return text.saidComputerRefundPending({ amount });
        case "computer_given_back":
            return text.saidComputerGivenBack({ amount });
        case "computer_price_unknown":
            return text.saidComputerPriceUnknown();
        case "computer_for_now":
            return text.saidComputerForNow({ amount });
        case "computer_used":
            return text.saidComputerUsed({ amount });
        case "app_charged":
            return text.saidAppCharged({ app, amount });
        case "app_settling":
            return text.saidAppSettling({ app });
        case "app_price_unknown":
            return text.saidAppPriceUnknown({ app });
        case "releasing_hold":
            return text.saidReleasingHold();
        case "hold_released":
            return text.saidHoldReleased({ amount });
        case "nothing_for_failed":
            return text.saidNothingForFailed();
        case "nothing_for_them":
            return text.saidNothingForThem();
        case "you_pay":
            return text.saidYouPay({ amount });
        case "stopped_rule":
            return text.saidStoppedRule();
        case "stopped_allowance":
            return text.saidStoppedAllowance();
        case "stopped_person":
            return text.saidStoppedPerson();
        case "stopped_pool":
            return text.saidStoppedPool();
        case "stopped_other":
            return text.saidStoppedOther();
        case "part_unreachable_pending":
            return text.saidPartUnreachablePending({ amount });
        case "part_unreachable":
            return say.micros === undefined ? text.saidPartUnreachable() : text.saidPartUnreachableAmount({ amount });
        case "part_problem_pending":
            return text.saidPartProblemPending({ amount });
        case "part_problem":
            return say.micros === undefined ? text.saidPartProblem() : text.saidPartProblemAmount({ amount });
        case "app_worked_charged":
            return text.saidAppWorkedCharged({ app, amount });
        case "app_worked_settling":
            return text.saidAppWorkedSettling({ app });
        case "app_worked_price_unknown":
            return text.saidAppWorkedPriceUnknown({ app });
        case "holds_releasing":
            return text.saidHoldsReleasing();
        case "holds_released":
            return text.saidHoldsReleased();
        case "holds_mixed":
            return text.saidHoldsMixed({ released: app, held: list(say.held) });
        case "search_confirmed":
            return text.saidSearchConfirmed({ app });
        case "search_not_charged":
            return text.saidSearchNotCharged();
        case "delivered":
            return text.saidDelivered({ app });
        case "part_returning":
            return text.saidPartReturning();
        case "part_returned":
            return text.saidPartReturned();
        case "steps":
            return [
                text.saidStepsWorked({ count: say.worked ?? 0 }),
                say.failed ? text.saidStepsFailed({ count: say.failed }) : "",
                say.unknown ? text.saidStepsUnknown({ count: say.unknown }) : "",
            ]
                .filter(Boolean)
                .join(" ");
        case "still_checking":
            return text.saidStillChecking();
        case "didnt_finish":
            return text.saidDidntFinish();
        case "stopped_nothing_done":
            return text.saidStoppedNothingDone();
        case "service_unreached":
            return text.saidServiceUnreached();
        case "returning":
            return text.saidReturning({ amount });
        case "unconfirmed":
            return app ? text.saidUnconfirmed({ app }) : text.saidUnconfirmedIt();
    }
}

/** The sentences under a receipt, in the reader's language. */
export const noteWords = (says: NoteSay[], text: Words, locale: string | undefined): string =>
    says.map((say) => sentence(say, text, locale)).join(" ");
