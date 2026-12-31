/** The checks' final decision is local. Model text alone cannot establish a read, identify a sender or settle an item. */
import { toldWord, meaning, sameState, keyOf, MAX_RAISED, offerOf, offerShown, refOf, type CheckRecords, type RaisedRef } from './BrickCheckRecords';
import type { CheckReads } from './BrickCheckReads';
import type { DecidedResult, DueRun } from './BrickRunner';
import type { TaskResult } from './BrickTaskRun';
import { hideSecrets } from './hideSecretsInChat';

// Reuse the short opening sentence, status line and message budgets of a check (BrickTaskRun).
const NAME_MAX = 70;
const LINE_MAX = 300;
const MESSAGE_MAX = 1200;
export const INCOMPLETE = "I couldn't check everything this time.";
const UNMATCHED = 'I could not match every item to its original reference.';
const line = (raw: unknown, max: number) => typeof raw === 'string' ? hideSecrets(raw).replace(/\s+/g, ' ').trim().slice(0, max) : '';

type Display = { name: string | null; detail: string };

/** As many rows of one list as a check looks at: more than a model writes in one answer, so a new thing listed after old ones is reached. */
const MAX_ROWS = MAX_RAISED * 100;

/** Every thing the model listed as new, each once (the last state wins). What they were already told is taken out before the report's limit. */
function listed(list: unknown): RaisedRef[] {
    if (!Array.isArray(list)) return [];
    const found = list.slice(0, MAX_ROWS).map(refOf).filter((one): one is RaisedRef => one !== null);
    return [...new Map(found.map((one) => [keyOf(one), one])).values()];
}

/** The new things a finish names, every one the decision looks at: each is held to the same receipt lookup before the finish is taken. */
export const namedIn = (result: TaskResult, args: Record<string, unknown>): RaisedRef[] => ('records' in result && result.records ? listed(args.raised) : []);

/** Whether the model listed a row that was left out: not a well formed reference, or past what is looked at (`most` distinct things). */
function droppedRows(list: unknown, most: number): boolean {
    if (!Array.isArray(list)) return false;
    if (list.length > MAX_ROWS || list.some((row) => refOf(row) === null)) return true;
    // Distinct references past the limit are dropped too: a thing nobody could keep is never "a repeat"
    return new Set(list.map((row) => keyOf(refOf(row)!))).size > most;
}

/** Only the actual chat delivery uses these fields. We never add display strings to the record or to progress. */
function displayFor(args: Record<string, unknown>) {
    const display = new Map<string, Display>();
    const pieces: string[] = [];
    for (const list of [args.held, args.raised]) {
        if (!Array.isArray(list)) continue;
        for (const row of list.slice(0, MAX_ROWS)) {
            const one = refOf(row);
            if (!one) continue;
            const name = line(row.name, NAME_MAX) || null;
            const detail = line(row.detail, LINE_MAX);
            display.set(keyOf(one), { name, detail });
            if (name) pieces.push(name);
            if (detail) pieces.push(detail);
        }
    }
    // Re-read adjacent fields as a stream. One credential broken across labels loses all its pieces.
    const joined = pieces.join('');
    const gathered = [args.held, args.raised].flatMap((list) => Array.isArray(list) ? list.slice(0, MAX_ROWS) : []);
    const names = gathered.map((row) => typeof row?.name === 'string' ? row.name : '').join('');
    const crossing = [joined, names, line(args.message, MESSAGE_MAX) + names, names + line(args.message, MESSAGE_MAX)].some((value) => hideSecrets(value) !== value);
    if (crossing) display.clear();
    return { display, crossing };
}

function changeLine(one: RaisedRef): string {
    if (one.state === 'paid' || one.state === 'settled') return 'A later receipt shows the payment was settled.';
    if (one.state === 'reversed') return 'The payment was reversed.';
    if (one.state === 'refunded') return 'The payment was refunded.';
    if (one.state === 'disputed') return 'The payment is disputed.';
    return 'The payment status changed.';
}

/** Use the time of the original notice, never a private reference, when no short name is available. */
function nameFrom(at: string, timeZone: string): string {
    try {
        return 'Item from ' + new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(new Date(at));
    } catch {
        return 'Earlier item';
    }
}

/** A picked reminder runs without a model, App calls, or a second pass over the whole task. */
export function itemReminder(run: DueRun): DecidedResult | null {
    if (!run.checkpoint) return null;
    const due = run.checkpoint.told.filter((one) => one.toldAt && one.settlement === 'remind' && one.remindAt && Date.parse(one.remindAt) <= Date.parse(run.dueAt)).slice(0, MAX_RAISED);
    if (!due.length) return null;
    const names = due.map((one) => nameFrom(one.toldAt!, run.timeZone));
    return {
        kind: 'tell', needsYou: false, progress: {}, names,
        message: 'Reminder: ' + names.join(', '),
        records: { raised: due.map(({ source, ref, state }) => ({ source, ref, state })), held: [], complete: false },
    };
}

/**
 * A goal never closes on a model's word: when it finds the outcome reached, its person is asked (close it, keep going or change it). A later
 * receipt that says otherwise, or an App that answered only in part, is said under the question and keeps nobody from being asked.
 * `askAgain`: a "keep going" from before does not silence it; Orbit holds it to once a day.
 */
export function decideCheck(run: DueRun, result: TaskResult, reads: CheckReads, args: Record<string, unknown>, waiting: boolean): DecidedResult {
    const schedule = run.kind === 'schedule';
    if (result.kind === 'cannot') {
        if (!schedule) return result;
        return { kind: 'tell', message: result.reason, progress: {}, needsYou: false };
    }
    const checkpoint = run.checkpoint ?? null;
    const partial = !waiting && (reads.incomplete || args.complete === false || ((args.complete === true || !!checkpoint) && !reads.readAnything));
    const { display, crossing } = displayFor(args);
    if (crossing && 'message' in result) result = { ...result, message: '[hidden]' };
    const named = namedIn(result, args);
    const verified = reads.verify(named);
    const heldRefs = reads.verify(result.records?.held ?? []);
    const held = new Map<string, RaisedRef>();
    const fresh = new Map<string, RaisedRef>();
    const labels = new Map<string, Display>();
    let edit = heldRefs.length > 0;
    for (const { original, actual } of [...heldRefs, ...verified]) {
        const key = keyOf(actual);
        const label = display.get(keyOf(original));
        if (label) labels.set(key, label);
        // A more recent receipt can supersede even an item the model left in held.
        if (!sameState(actual.state, original.state)) {
            labels.set(key, { name: 'Payment', detail: changeLine(actual) });
            edit = true;
        }
        const onRecord = toldWord(checkpoint, actual);
        if (onRecord !== null) {
            held.set(key, { ...actual, state: onRecord });
            if (named.includes(original)) edit = true;
        } else if (named.includes(original) || !sameState(actual.state, original.state) || checkpoint?.told.some((old) => keyOf(old) === key && old.toldState && !sameState(old.state, actual.state))) {
            if (!named.includes(original)) edit = true;
            fresh.set(key, actual);
        }
    }
    for (const key of fresh.keys()) held.delete(key);
    const raised = [...fresh.values()].slice(0, MAX_RAISED);
    const identified = (!Array.isArray(args.held) || heldRefs.length === args.held.length) && (!Array.isArray(args.raised) || verified.length === args.raised.length);
    const records: CheckRecords = {
        raised,
        held: [...held.values()].slice(0, MAX_RAISED),
        complete: !!result.records?.complete && !partial && !waiting && fresh.size === raised.length && held.size <= MAX_RAISED && identified && ![...heldRefs, ...verified].some((one) => one.conflicted),
    };
    const facts = result.records || raised.length || held.size ? { records } : {};
    // A named thing the parser dropped (a malformed reference, or one past the cap) is as unverified as one the reads never showed
    const unverified = named.length !== verified.length || droppedRows(args.raised, MAX_ROWS) || droppedRows(args.held, MAX_RAISED);
    const quiet = !raised.length && !unverified && (named.length || held.size);
    // A goal whose date passed asks on the date alone: no read is evidence for that, so no missing read can turn it into a failure.
    const deadline = result.kind === 'ask' && result.ask === 'date_passed';
    const uncertain = partial && !raised.length && !deadline;
    // More was listed than is looked at and none of what was looked at is new: the rest may be, so this is no look a watch can end on
    if (run.kind === 'watch' && !raised.length && Array.isArray(args.raised) && args.raised.length > MAX_ROWS) return { kind: 'cannot', reason: INCOMPLETE };
    // A watch that has spoken and is still on gets one more look for the rest. Something was read and nothing is new: that is its look,
    // not a failed check (Orbit ends it after a few such looks), so an App that always answers in pages never keeps it on for good
    const spokeBefore = !!run.history?.lastMessage;
    if (run.kind === 'watch' && spokeBefore && uncertain && reads.readAnything && !unverified) return { kind: 'nothing_new', progress: result.progress, ...facts };
    const found = result.kind === 'reached';
    if (!schedule && uncertain && !found) return { kind: 'cannot', reason: INCOMPLETE };
    let under = '';
    // About the things a goal's question is about (what it held back only when it names none), and one that did not stay paid first
    const later = (verified.length ? verified : heldRefs).filter(({ original, actual }) => !sameState(actual.state, original.state));
    const differs = later.find(({ actual }) => meaning(actual.state) !== 'paid') ?? later[0];
    // A goal's own question is sent as written, so a later receipt that changes what it says is put under it
    if (result.kind === 'ask' && differs) under = changeLine(differs.actual);
    if (result.kind === 'reached') {
        // Nothing read at all shows nothing
        if (!reads.readAnything) return { kind: 'cannot', reason: INCOMPLETE };
        under = [...(differs ? [changeLine(differs.actual)] : []), ...(partial ? [INCOMPLETE] : [])].join('\n');
        result = { kind: 'ask', ask: 'unsure', message: result.message.slice(0, MESSAGE_MAX), progress: result.progress, ...(result.records ? { records: result.records } : {}) };
    }
    const { records: _original, ...bare } = result;
    if (!schedule && result.kind === 'tell' && quiet) return { kind: 'nothing_new', progress: result.progress, ...facts };
    if (result.kind === 'nothing_new' && !raised.length) return { ...bare, ...facts };
    const names = raised.map((one) => labels.get(keyOf(one))?.name ?? null);
    // What can be said of each thing in a line of its own; none has nothing to say but that it is new
    const said = raised.map((one) => labels.get(keyOf(one))?.detail || labels.get(keyOf(one))?.name || '');
    const extras = raised.length ? { names } : {};
    // The model's own message can be longer than a chat message holds; it was cut when its finish was read
    const cut = typeof args.message === 'string' && hideSecrets(args.message).trim().length > MESSAGE_MAX;
    // The things as whole lines under the words, for a message cut short, and which of them went in
    const withLines = (words: string, max = MESSAGE_MAX, from = said): { words: string; at: number[] } => {
        const lines: string[] = [];
        const at: number[] = [];
        for (const [index, text] of from.entries()) {
            if (!text) continue;
            if ([...lines, text].join('\n').length > MESSAGE_MAX / 2) break;
            lines.push(text);
            at.push(index);
        }
        const under = lines.join('\n');
        if (!under) return { words, at };
        const whole = hideSecrets(`${words.slice(0, max - under.length - 1)}\n${under}`).slice(0, max);
        return { words: whole, at: at.filter((index) => whole.includes(from[index])) };
    };
    // What was cut off may have carried news: it is no complete look, whatever was listed
    if (cut) records.complete = false;
    // What the message offers (one reminder or one watch) travels with it only when the words the person reads say it
    const offered = offerOf(args.offer);
    const offering = (message: string) => (offered && offerShown(offered, message) ? { offer: offered } : {});
    if (result.kind === 'ask') {
        const asked = { ...result, ...(found ? { askAgain: true } : {}) };
        // The line under the question takes its room first: words it pushes off the end are cut as much as any others
        const room = under ? MESSAGE_MAX - under.length - 1 : MESSAGE_MAX;
        const short = cut || result.message.length > room;
        if (short) records.complete = false;
        const withUnder = (words: string): string => (under ? `${words.slice(0, room)}\n${under}` : words);
        if (!short || !raised.length) return { ...asked, message: withUnder(result.message), ...facts, ...extras, ...(raised.length && !found && !under ? offering(result.message) : {}) };
        // Nothing is recorded as told, so a later check can say it again. A found outcome may close it now, so the things are said here
        return { ...asked, message: withUnder(found ? withLines(result.message, room).words : result.message), records: { ...records, raised: [] } };
    }

    // Mixed news cannot safely reuse prose about both old and new items. Compose from the fresh lines only.
    const clean = (text: string) => text.replace(/^\s*Still open:.*$/gim, '').trim();
    const changed = raised.map((one) => {
        const label = labels.get(keyOf(one));
        return clean(label?.detail || [label?.name ?? 'New item', one.state?.replace(/_/g, ' ')].filter(Boolean).join(' · ')) || 'New item';
    });
    let rebuild = edit || partial || result.kind === 'nothing_new';
    let still = '';
    if (schedule && checkpoint) {
        const open = checkpoint.told.filter((one) => one.toldAt && one.toldState && (!one.settlement || one.settlement === 'open') &&
            !fresh.has(keyOf(one)) && !['paid', 'settled', 'resolved'].includes(one.state));
        if (open.length) {
            const openNames = open.map((one) => labels.get(keyOf(one))?.name ?? nameFrom(one.toldAt!, run.timeZone));
            still = line('Still open: ' + openNames.join(', '), LINE_MAX);
        }
    }
    // The model's own words would lose their end here (to the chat limit or to the footer), and with it news that would then count as told.
    // Words that fit by themselves are kept and the footer goes. Words over the chat limit give way to whole item lines when every new
    // item has something to say; otherwise they are kept as far as they fit, and nothing is recorded as told.
    let untold = false;
    if (!rebuild && (cut || (still && clean(result.kind === 'tell' ? result.message : '').length + still.length + 1 > MESSAGE_MAX))) {
        if (cut && raised.length && said.every(Boolean)) rebuild = true;
        else {
            still = '';
            untold = cut;
        }
    }
    const head = rebuild && schedule && !partial ? [clean(line(args.briefing, LINE_MAX))].filter(Boolean) : [];
    const tail = rebuild ? [...(partial ? [INCOMPLETE] : []), ...(still ? [still] : [])] : [];
    // Whole item lines only: a thing the message could not hold is never recorded as told, so a later check still reports it
    let fit = 0;
    if (rebuild) {
        let room = MESSAGE_MAX - [...head, ...tail].reduce((sum, text) => sum + text.length + 1, 0);
        for (const text of changed) {
            if (text.length + 1 > room) break;
            room -= text.length + 1;
            fit += 1;
        }
    }
    const compose = (count: number): string => {
        const lines = rebuild ? [...head, ...changed.slice(0, count), ...(partial ? [INCOMPLETE] : [])] : ['message' in result ? result.message : ''];
        let text = lines.filter(Boolean).join('\n').replace(/^\s*Still open:.*$/gim, '').trim();
        if (!text) text = unverified ? UNMATCHED : 'Nothing new in this check.';
        if (still) text = text.slice(0, MESSAGE_MAX - still.length - 1) + '\n' + still;
        return hideSecrets(text);
    };
    let message = compose(fit);
    // Hiding a secret that crosses two lines can make the text longer: fewer whole lines go out, never a line cut in the middle
    while (rebuild && fit > 0 && message.length > MESSAGE_MAX) message = compose(--fit);
    // Nothing to say and something it could not match: it has not seen that there is nothing new, so a watch is not ended by it. That is
    // said once; a watch that has spoken keeps it as a check that could not finish
    const unmatched = run.kind === 'watch' && message === UNMATCHED;
    if (unmatched && spokeBefore) return { kind: 'cannot', reason: INCOMPLETE };
    // Which of the new things the message carries: those are told
    let at = untold ? [] : raised.map((_, index) => index).slice(0, rebuild ? fit : raised.length);
    // What the cut words of a watch lost is written under them now, as far as it fits. A watch that has spoken before lists a thing with no
    // words of its own too, so it never says the same long message over and over
    if (untold && run.kind === 'watch') ({ words: message, at } = withLines(message, MESSAGE_MAX, spokeBefore ? said.map((text, index) => text || changed[index]) : said));
    const carried = at.map((index) => raised[index]);
    if (carried.length < raised.length) {
        records.raised = carried;
        records.complete = false;
    }
    // A watch speaks once. News known to be left keeps it on until it is said, also when this message could carry none of it: an earlier try
    // at saying it never counts as said. What was told is on record, so it is not said again. A look that was not whole, or a cut message
    // with nothing to name, keeps it on for one more check only: not once it has spoken before
    // (`fresh` is every new thing, also past what one report records; rows past what is looked at count as left when this one carried some)
    const left = carried.length < fresh.size || (carried.length > 0 && Array.isArray(args.raised) && args.raised.length > MAX_ROWS);
    const once = !spokeBefore && (partial || (untold && carried.length === 0));
    const more = run.kind === 'watch' && (left || once || unmatched);
    return {
        kind: 'tell', progress: result.progress, needsYou: result.kind === 'tell' && result.needsYou, ...(more ? { more: true } : {}),
        message: message.slice(0, MESSAGE_MAX), ...facts, ...(carried.length ? { names: at.map((index) => names[index]) } : {}),
        ...(!rebuild && carried.length === 1 ? offering(message) : {}),
    };
}
