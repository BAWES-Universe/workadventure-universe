/** The checks' final decision is local. Model text alone cannot establish a read, identify a sender or settle an item. */
import { toldWord, meaning, sameState, keyOf, MAX_RAISED, refOf, type CheckRecords, type RaisedRef } from './BrickCheckRecords';
import { calledOff, writtenIds, type CheckReads } from './BrickCheckReads';
import type { DueRun } from './BrickRunner';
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

/** Whether the model listed a row that is not a well formed reference (it was left out when the lists were read). */
function droppedRows(list: unknown): boolean {
    if (!Array.isArray(list)) return false;
    if (list.length > MAX_RAISED * 2 || list.some((row) => refOf(row) === null)) return true;
    // Distinct references past the limit are dropped too: a thing nobody could keep is never "a repeat"
    return new Set(list.map((row) => keyOf(refOf(row)!))).size > MAX_RAISED;
}

/** Rows the model listed under an id the records never take: still things it says it rests on. */
export function unrecordedOf(args: Record<string, unknown>): { ref: string; state?: string }[] {
    return [args.raised, args.held].flatMap((rows) => (Array.isArray(rows) ? rows : [])).flatMap((row: unknown) => {
        const { ref, state } = (row ?? {}) as { ref?: unknown; state?: unknown };
        return typeof ref === 'string' && !refOf(row) ? [{ ref: ref.trim(), ...(typeof state === 'string' ? { state: state.trim() } : {}) }] : [];
    });
}

/** Words that make a goal one about money arriving or a bill, in English or Arabic. */
const ABOUT_MONEY = /\b(?:paid|unpaid|pay|pays|paying|payments?|settled?|invoices?|bills?|money)\b|دفع|سداد|مدفوع|فاتور/i;

/**
 * A goal closes on its own only over evidence that plainly shows it. A payment that was turned back, failed or is still owed may be what
 * the person wanted (a refund) or the very opposite ("Invoice paid"), and a reference found nowhere shows nothing: what to add to the
 * question the person is asked then, with the things it is about, or null when the goal may close. What a thing's receipts say counts
 * whatever state the model gave it, and a goal that points at nothing answers for every payment it read that is not settled.
 */
function doubtAbout(run: DueRun, result: TaskResult, verified: { original: RaisedRef; actual: RaisedRef }[], reads: CheckReads, args: Record<string, unknown>): { line: string; refs: string[] } | null {
    const cited = [...(('records' in result && result.records?.raised) || []), ...(('records' in result && result.records?.held) || [])];
    const unrecorded = unrecordedOf(args);
    const words = `${String(args.message ?? '')}\n${String(args.evidence ?? '')}`;
    const written = writtenIds(words);
    const found = reads.against(cited.map(({ source, ref }) => ({ source, ref })), words, unrecorded.map(({ ref }) => ({ ref })));
    // Called off, and listed as called off: nothing is held against what the model itself says
    const receipts = found.filter((one) => !(calledOff(one.state) && cited.some((said) => said.ref === one.ref && said.state === one.state)));
    const unasked = cited.length || unrecorded.length || written.length || found.length ? [] : reads.unsettled();
    // A thing the reads show only as words has no receipt to go by: the state the model gave it is what it rests on
    const states = [
        ...cited.map((one) => ({ ref: one.ref, state: verified.find((pair) => pair.original === one)?.actual.state ?? one.state })),
        ...unrecorded,
    ].filter(({ state }) => meaning(state) && meaning(state) !== 'paid');
    // About money: any word an App gives the thing that does not say it was paid keeps the goal open, and so does a page that says it was not
    const money = ABOUT_MONEY.test([run.words, run.outcome, run.condition, args.message, args.evidence].join('\n'));
    const named = [...cited.map((one) => one.ref), ...unrecorded.map((one) => one.ref), ...written];
    const page = money ? reads.pageTurnedBack() : null;
    const unpaid = money ? [...reads.notPaid(named.length ? named : undefined), ...(page ? [{ ref: '', state: page }] : [])] : [];
    const not = [...receipts, ...unasked, ...states, ...unpaid];
    if (not.length) return { line: changeLine({ source: '', ref: '', state: not[0].state ?? 'unclear' }), refs: not.map((one) => one.ref) };
    const nowhere = named.filter((ref) => !reads.mentions(ref));
    return nowhere.length ? { line: UNMATCHED, refs: nowhere } : null;
}

/** More things than one report lists: the ones past it were never looked at here. */
function overflowed(list: unknown): boolean {
    return Array.isArray(list) && new Set(list.map(refOf).filter((one) => one !== null).map((one) => keyOf(one!))).size > MAX_RAISED;
}

/** Only the actual chat delivery uses these fields. We never add display strings to the record or to progress. */
function displayFor(args: Record<string, unknown>) {
    const display = new Map<string, Display>();
    const pieces: string[] = [];
    for (const list of [args.held, args.raised]) {
        if (!Array.isArray(list)) continue;
        for (const row of list.slice(0, MAX_RAISED * 2)) {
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
    const gathered = [args.held, args.raised].flatMap((list) => Array.isArray(list) ? list.slice(0, MAX_RAISED * 2) : []);
    const names = gathered.map((row) => typeof row?.name === 'string' ? row.name : '').join('');
    const crossing = [joined, names, line(args.message, MESSAGE_MAX) + names, names + line(args.message, MESSAGE_MAX)].some((value) => hideSecrets(value) !== value);
    if (crossing) display.clear();
    return { display, crossing };
}

function changeLine(one: RaisedRef): string {
    if (one.state === 'paid' || one.state === 'settled') return 'A later receipt shows the payment was settled.';
    if (one.state === 'reversed') return 'The payment was reversed.';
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
export function itemReminder(run: DueRun): TaskResult | null {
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

/** Whether a later receipt says something else than the state the model gave for a thing. */
const contradictedBy = ({ original, actual }: { original: RaisedRef; actual: RaisedRef }): boolean => !sameState(actual.state, original.state);

/** `disputed`: the run was shown a later receipt against something it cited, and its final word did not take that state on. */
export function decideCheck(run: DueRun, result: TaskResult, reads: CheckReads, args: Record<string, unknown>, waiting: boolean, disputed = false): TaskResult {
    const schedule = run.kind === 'schedule';
    if (result.kind === 'cannot') {
        if (!schedule) return result;
        return { kind: 'tell', message: result.reason, progress: {}, needsYou: false };
    }
    const checkpoint = run.checkpoint ?? null;
    const partial = !waiting && (reads.incomplete || args.complete === false || ((args.complete === true || !!checkpoint) && !reads.readAnything));
    const { display, crossing } = displayFor(args);
    if (crossing && 'message' in result) result = { ...result, message: '[hidden]' };
    const named = result.records?.raised ?? [];
    const verified = reads.verify(named);
    const heldRefs = reads.verify(result.records?.held ?? []);
    // A goal never closes against a later receipt
    if (result.kind === 'reached' && (disputed || [...heldRefs, ...verified].some(contradictedBy))) return { kind: 'cannot', reason: INCOMPLETE };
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
        complete: !!result.records?.complete && !partial && !waiting && fresh.size === raised.length && held.size <= MAX_RAISED && identified,
    };
    const { records: _original, ...bare } = result;
    const facts = result.records || raised.length || held.size ? { records } : {};
    // A named thing the parser dropped (a malformed reference, or one past the cap) is as unverified as one the reads never showed
    const unverified = named.length !== verified.length || droppedRows(args.raised) || droppedRows(args.held);
    const quiet = !raised.length && !unverified && (named.length || held.size);
    const uncertain = partial && !raised.length;
    // A watch that has spoken and is still on gets one more look for the rest. Something was read and nothing is new: that is its look,
    // not a failed check (Orbit then ends it), so an App that always answers in pages never keeps it on for good
    const spokeBefore = !!run.history?.lastMessage;
    if (run.kind === 'watch' && spokeBefore && uncertain && reads.readAnything && !named.length) return { kind: 'nothing_new', progress: result.progress, ...facts };
    if (!schedule && (uncertain || (partial && result.kind === 'reached'))) return { kind: 'cannot', reason: INCOMPLETE };
    let doubted: string[] = [];
    if (result.kind === 'reached') {
        // Nothing read at all shows nothing
        if (!reads.readAnything) return { kind: 'cannot', reason: INCOMPLETE };
        const doubt = doubtAbout(run, result, [...heldRefs, ...verified], reads, args);
        // It stays open and they say: the same question a goal that is not sure asks
        if (doubt) {
            doubted = doubt.refs;
            result = { kind: 'ask', ask: 'unsure', message: `${result.message.slice(0, MESSAGE_MAX - doubt.line.length - 1)}\n${doubt.line}`, progress: result.progress, ...(result.records ? { records: result.records } : {}) };
        }
    }
    if (!schedule && result.kind === 'tell' && quiet) return { kind: 'nothing_new', progress: result.progress, ...facts };
    if (result.kind === 'nothing_new' && !raised.length) return { ...bare, ...facts };
    const names = raised.map((one) => labels.get(keyOf(one))?.name ?? null);
    // What can be said of each thing in a line of its own; none has nothing to say but that it is new
    const said = raised.map((one) => labels.get(keyOf(one))?.detail || labels.get(keyOf(one))?.name || '');
    const extras = raised.length ? { names } : {};
    // The model's own message can be longer than a chat message holds; it was cut when its finish was read
    const cut = typeof args.message === 'string' && hideSecrets(args.message).trim().length > MESSAGE_MAX;
    // The things as whole lines under the words, for a message cut short, and which of them went in
    const withLines = (words: string): { words: string; at: number[] } => {
        const lines: string[] = [];
        const at: number[] = [];
        for (const [index, text] of said.entries()) {
            if (!text) continue;
            if ([...lines, text].join('\n').length > MESSAGE_MAX / 2) break;
            lines.push(text);
            at.push(index);
        }
        const under = lines.join('\n');
        if (!under) return { words, at };
        const whole = hideSecrets(`${words.slice(0, MESSAGE_MAX - under.length - 1)}\n${under}`).slice(0, MESSAGE_MAX);
        return { words: whole, at: at.filter((index) => whole.includes(said[index])) };
    };
    // What was cut off may have carried news: it is no complete look, whatever was listed
    if (cut) records.complete = false;
    if (result.kind === 'ask' || result.kind === 'reached') {
        // "Keep going" answered what was asked about: a doubt about something they have not been told of is put to them again
        const askAgain = result.kind === 'ask' && raised.some((one) => doubted.includes(one.ref));
        if (!cut || !raised.length) return { ...result, ...facts, ...extras, ...(askAgain ? { askAgain: true } : {}) };
        // Nothing is recorded as told, so a later check can say it again. A goal that reached its outcome has none: it says the things now
        return { ...result, message: result.kind === 'reached' ? withLines(result.message).words : result.message, records: { ...records, raised: [], complete: false } };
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
    // Which of the new things the message carries: those are told
    let at = untold ? [] : raised.map((_, index) => index).slice(0, rebuild ? fit : raised.length);
    // What the cut words of a watch lost is written under them now, as far as it fits
    if (untold && run.kind === 'watch') ({ words: message, at } = withLines(message));
    const carried = at.map((index) => raised[index]);
    if (carried.length < raised.length) {
        records.raised = carried;
        records.complete = false;
    }
    // A watch speaks once. News known to be left keeps it on until it is said; what was told is on record, so it is not said again. A look
    // that was not whole, or a cut message that could record nothing, keeps it on for one more check only: not once it has spoken before
    const left = carried.length > 0 && (carried.length < raised.length || overflowed(args.raised));
    const once = !spokeBefore && (partial || (untold && carried.length === 0));
    const more = run.kind === 'watch' && (left || once);
    return {
        kind: 'tell', progress: result.progress, needsYou: result.kind === 'tell' && result.needsYou, ...(more ? { more: true } : {}),
        message: message.slice(0, MESSAGE_MAX), ...facts, ...(carried.length ? { names: at.map((index) => names[index]) } : {}),
    };
}
