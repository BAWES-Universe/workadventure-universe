import { get, writable } from "svelte/store";
import { locale } from "../../../i18n/i18n-svelte";
import { botApiService } from "../../external-modules/bots/services/BotApiService";

/**
 * The notes taken back, and the words people sent with notes, in this session (mock "Brick reports inbox"), by id, so the line under the
 * answer and its sheet agree. Orbit keeps the truth: the sheet reads it when it opens, so a note taken back or words sent on another
 * device show here too.
 */
export const takenBackReports = writable<ReadonlySet<string>>(new Set());
export const sentReportWords = writable<ReadonlyMap<string, string>>(new Map());

type Receipt = NonNullable<NonNullable<Awaited<ReturnType<typeof botApiService.brickReportStatus>>>["receipt"]>;
export const privateReceipts = writable<ReadonlyMap<string, Receipt>>(new Map());
const markTakenBack = (id: string) => {
    takenBackReports.update((now) => new Set([...now, id]));
    privateReceipts.update((now) => {
        const next = new Map(now);
        next.delete(id);
        return next;
    });
};
const markWords = (id: string, words: string) => sentReportWords.update((now) => new Map([...now, [id, words]]));

/** Takes a note back. "taken", "too_late" or "failed", as Orbit said. */
export async function takeBackReport(id: string, key: string): Promise<"taken" | "too_late" | "failed"> {
    const outcome = await botApiService.takeBackBrickReport(id, key);
    if (outcome === "taken") markTakenBack(id);
    return outcome;
}

/** Sends the person's own words with a note, exactly as shown. "sent", "too_late", "taken_back" or "failed". */
export async function sendReportWords(
    id: string,
    key: string,
    words: string
): Promise<"sent" | "too_late" | "taken_back" | "failed"> {
    const answer = await botApiService.addBrickReportWords(id, key, words);
    if (answer.outcome === "sent") markWords(id, answer.words);
    if (answer.outcome === "taken_back") markTakenBack(id);
    return answer.outcome;
}

/** For each note, how many status reads were asked and the newest one Orbit answered: a slower earlier read can't put back what it saw. */
const readsAsked = new Map<string, number>();
const readAnswered = new Map<string, number>();

/** Reads what became of a note from Orbit, so this device shows what another did. Nothing changes when Orbit can't say (false). */
export async function readReportStatus(id: string, key: string): Promise<boolean> {
    const read = (readsAsked.get(id) ?? 0) + 1;
    readsAsked.set(id, read);
    const status = await botApiService.brickReportStatus(id, key, get(locale));
    if (status?.state === "taken_back") markTakenBack(id);
    else if (status?.state === "live") {
        if (status.words) markWords(id, status.words);
    }
    // An answer from Orbit replaces what was held, with nothing when it gives no receipt. A read a later one already answered changes nothing
    if (status && read > (readAnswered.get(id) ?? 0)) {
        readAnswered.set(id, read);
        // A read asked before the note was taken back can answer after it: it must not put the receipt back
        const receipt = status.state === "live" && !get(takenBackReports).has(id) ? status.receipt : undefined;
        privateReceipts.update((now) => {
            const next = new Map(now);
            if (receipt) next.set(id, receipt);
            else next.delete(id);
            return next;
        });
    }
    return status !== null && status !== undefined;
}

/** Notes already read in this session from the line under an answer: a line drawn again (scrolling, a new message) asks Orbit no more. */
const readOnce = new Set<string>();

/**
 * Reads what became of a note once per session, for the line under the answer: "Taken back" on another device shows without a tap.
 * Held while it is being read, so lines drawn at the same moment ask once; let go when Orbit could not say, so the next line drawn asks again.
 */
export function readReportStatusOnce(id: string, key: string): Promise<void> {
    if (readOnce.has(id)) return Promise.resolve();
    readOnce.add(id);
    return readReportStatus(id, key)
        .catch(() => false)
        .then((read) => {
            if (!read) readOnce.delete(id);
        });
}
