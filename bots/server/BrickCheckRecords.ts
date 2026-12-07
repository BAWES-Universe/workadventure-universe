/**
 * What a check has already told its person (mock "tell once" 6 Dec, step 2, game half). Orbit keeps one record per thing, by the source's own stable id
 * (a message id, an invoice id): never its subject, its words or a link. A check is handed those ids with its run and says, when it ends, which things it
 * found (`raised`), which it left out because the person was already told that very state (`held`) and whether it looked at everything it meant to
 * (`complete`). Pure: nothing here reads a model, a tool or the network.
 *
 *  - An id counts only when the run's own tool results contain it: a check that invents or reshapes an id records nothing for it.
 *  - A message whose every id is a repeat (told, in the same state) is not said: a watch or a goal is silent then (a briefing is always delivered, and a
 *    reminder never runs on a model).
 *  - A thing that CHANGED (a failed payment that was paid) is not a repeat: its new state is told once.
 */

/** One thing, as the source calls it: `source` ("gmail"), `ref` (its own id), and a short word for what it saw ("failed", "paid"). */
export interface RaisedRef {
    source: string;
    ref: string;
    state?: string;
}

/** One record as Orbit hands it out with a run. */
export interface HandedRecord {
    source: string;
    ref: string;
    /** What it was last seen as. */
    state: string;
    /** What the person was last told it was; null when they were never told. */
    toldState: string | null;
    toldAt: string | null;
}

/** What a check is handed: the ids of what it already raised and when it last looked completely. */
export interface Checkpoint {
    lastCompleteAt: string | null;
    told: HandedRecord[];
}

/** What a run came back with about the things it saw. */
export interface CheckRecords {
    /** What the check found that matters now; for a message, what that message tells. */
    raised: RaisedRef[];
    /** What it found and left out because the person was already told that very state. */
    held: RaisedRef[];
    /** The check looked at everything it meant to (no source denied, none cut short). */
    complete: boolean;
}

/** The most things one report lists (Orbit keeps the same many). */
export const MAX_RAISED = 50;
/** The most things a check is told it already raised, in its prompt. */
export const MAX_TOLD_IN_PROMPT = 50;
/** The most told things kept to judge a repeat by (Orbit keeps the same many per check), however few of them the prompt lists. */
export const MAX_TOLD_KEPT = 500;

// The same shapes Orbit takes: a source is a short lowercase word, an id is the source's own (no spaces, no link), a state is a short lowercase word
const SOURCE = /^[a-z0-9][a-z0-9_.:-]{0,39}$/;
const REF = /^[A-Za-z0-9_.:@=+/~<>$%-]{1,200}$/;
const STATE = /^[a-z0-9][a-z0-9_-]{0,23}$/;

const refOf = (raw: unknown): RaisedRef | null => {
    if (typeof raw !== 'object' || raw === null) return null;
    const one = raw as Record<string, unknown>;
    if (typeof one.source !== 'string' || typeof one.ref !== 'string') return null;
    const source = one.source.trim();
    const ref = one.ref.trim();
    if (!SOURCE.test(source) || !REF.test(ref) || ref.includes('://')) return null;
    if (one.state === undefined) return { source, ref };
    if (typeof one.state !== 'string') return null;
    const state = one.state.trim();
    return STATE.test(state) ? { source, ref, state } : null;
};

/** The ids a model listed, only the well formed ones, each thing once (the last state wins), no more than Orbit keeps. Anything else is left out: the report still stands. */
export function refsOf(raw: unknown): RaisedRef[] {
    if (!Array.isArray(raw)) return [];
    const kept = new Map<string, RaisedRef>();
    for (const item of raw.slice(0, MAX_RAISED * 2)) {
        const one = refOf(item);
        if (one) kept.set(`${one.source}\u0000${one.ref}`, one);
        if (kept.size >= MAX_RAISED) break;
    }
    return [...kept.values()];
}

/** What a model ended a check with about its things (nothing: no ids, not complete). */
export function recordsOf(args: Record<string, unknown>): CheckRecords {
    return { raised: refsOf(args.raised), held: refsOf(args.held), complete: args.complete === true };
}

/** Whether a run came back with anything to say about its things (a result with none keeps the shape it always had). */
export const hasRecords = (records: CheckRecords): boolean => records.raised.length > 0 || records.held.length > 0 || records.complete;

/** What Orbit handed out, only when it is what a checkpoint is (an older Orbit hands none). */
export function checkpointOf(raw: unknown): Checkpoint | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const point = raw as Record<string, unknown>;
    const told: HandedRecord[] = [];
    if (Array.isArray(point.told)) {
        for (const item of point.told.slice(0, MAX_TOLD_KEPT)) {
            const one = refOf(item);
            const record = item as Record<string, unknown>;
            if (!one) continue;
            told.push({
                source: one.source,
                ref: one.ref,
                state: one.state ?? (typeof record.state === 'string' && STATE.test(record.state) ? record.state : 'seen'),
                toldState: typeof record.toldState === 'string' && STATE.test(record.toldState) ? record.toldState : null,
                toldAt: typeof record.toldAt === 'string' && record.toldAt ? record.toldAt : null,
            });
        }
    }
    const at = typeof point.lastCompleteAt === 'string' && !Number.isNaN(Date.parse(point.lastCompleteAt)) ? point.lastCompleteAt : null;
    return { lastCompleteAt: at, told };
}

const keyOf = (one: { source: string; ref: string }): string => `${one.source}\u0000${one.ref}`;

/** Only the ids that appear, as they are, in what the run's tools gave back: an id the check invented or changed records nothing. */
export function onlySeen(refs: RaisedRef[], seenText: string): RaisedRef[] {
    return refs.filter((one) => one.ref.length >= 4 && seenText.includes(one.ref));
}

/** Whether the person was already told this very thing in this very state. */
export function isRepeat(checkpoint: Checkpoint | null, one: RaisedRef): boolean {
    if (!checkpoint) return false;
    const record = checkpoint.told.find((kept) => keyOf(kept) === keyOf(one));
    return !!record && record.toldAt !== null && record.toldState === (one.state ?? 'seen');
}

/** Whether a message that carries these things says nothing new: there are some, and each is a repeat. */
export function allRepeats(checkpoint: Checkpoint | null, raised: RaisedRef[]): boolean {
    return raised.length > 0 && raised.every((one) => isRepeat(checkpoint, one));
}

/** The lines a check is told about what it already told (ids and states only: never a subject or a word). Nothing for a check with no checkpoint. */
export function checkpointLines(checkpoint: Checkpoint | null, clock: (at: string) => string): string[] {
    if (!checkpoint) return [];
    const lines: string[] = [];
    if (checkpoint.lastCompleteAt) lines.push(`Your last complete look at this started ${clock(checkpoint.lastCompleteAt)}: look from there (a thing that arrived while it read is after that time).`);
    else lines.push('No earlier check of this looked at everything: do not take anything as seen before, except what is listed below.');
    const told = checkpoint.told.filter((one) => one.toldAt !== null && one.toldState !== null);
    if (told.length > 0) {
        lines.push('Things your person was already told, by the id the source gives each (their state when they were told):', ...told.slice(0, MAX_TOLD_IN_PROMPT).map((one) => `- ${one.source} ${one.ref} (${one.toldState})`));
    } else {
        lines.push('Nothing from this check has been told to your person yet.');
    }
    return lines;
}
