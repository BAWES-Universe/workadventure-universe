/**
 * The steps line a reply shows while the bot uses its tools (#1545): one line per reply instead of a "🔍 tool_name..."
 * message per call. Each step says what the bot does in plain words, about what, and whether it worked. The game draws
 * it from the `universe.steps` field of one direct message that the bot server updates in place.
 */
import { CHANGE_ARTIFACT_TOOL, CUT_OFF_STEP_NOTE, LIST_ARTIFACTS_TOOL, MAKE_ARTIFACT_TOOL, cutOffStepDone } from './ArtifactTools';
import { MAKE_BRICK_TOOL } from './BrickTools';
import { MAKE_FILE_TOOL } from './MakeFileTool';
import { REPORT_TOOL } from './ReportTools';
import { FORGET_MEMORY_TOOL } from './MemoryTools';
import { COMPUTER_TOOL } from './ComputerTools';
import { COMPUTER_JOBS_TOOL } from './ComputerControlTools';
import { CHANGE_TASK_TOOL, SET_BRIEFING_TOOL, SET_GOAL_TOOL, SET_REMINDER_TOOL, SET_WATCH_TOOL } from './BrickTasks';
import { instantSlugOf, isInstantTool } from './InstantTools';
import { hideSecrets } from '../server/hideSecretsInChat';
import { actionName, batchCalls, batchExtras, describeBatch, plainLabel, plainWords, readsAsWords, withoutProvider } from '../mcp/AppBatch';
import { batchRecords } from './ToolFileLinks';

/** What a step is about, for the working emoji beside the bot's Woka (#1667): reading ("📖"), searching ("🔎") or writing ("✍️"). */
export type StepKind = 'read' | 'search' | 'write';

/** The field of the steps message, read by the game. */
export const STEPS_KEY = 'universe.steps';

/** A tool call as the steps line shows it. */
export interface ToolStep {
    /** The call's id, so its result finds it. */
    id: string;
    /** While it runs, e.g. "Reading workadventu.re" or "Using Generate music". */
    doing: string;
    /** Once it ran, e.g. "Read a page". */
    done: string;
    /** What it is about: the prompt, search, link or title, on one short line. */
    detail?: string;
    /** Steps with the same group are counted together in the summary. */
    group: string;
    /** What the call is about; the game shows it as the working emoji. */
    kind?: StepKind;
    /** A batch call named by what its tools do. A call announced before its arguments were complete is not, and is renamed once they are. */
    byActions?: boolean;
}

/** One labelled line of what a step sent or got back, for a step opened in a direct message (#2061). */
export interface StepLine {
    label?: string;
    text: string;
}

/** How a call ended. */
export interface ToolStepResult {
    id: string;
    ok: boolean;
    /** A card waits for the person's OK: nothing ran yet, which is not a failure (#2061). */
    waiting?: boolean;
    /** What the call sent and got back, in plain lines. Only set where nobody else reads the reply (a direct message). */
    shows?: StepLine[];
    /** It went out and no answer came back: it may have run (#1692). Shown as "no answer", not as didn't work. */
    unknown?: boolean;
    /** Why it didn't work, short and without links. */
    note?: string;
    /** When the call settled, so a quick call is not timed with the slowest one it ran beside (#2061). */
    at?: number;
    /** The call asked a question or changed nothing: neither done nor failed, so it never counts as "didn't work" (the step's own words say what happened). */
    noChange?: boolean;
    /** What the step says once it has ended, when "Forgot" or "Read a page" would be untrue ("Didn't forget anything"). */
    done?: string;
    /** In a direct message: a name the call is about (a mail's subject, a sheet's or page's name), when the step had none. */
    detail?: string;
    /** In a direct message: what the files this call handed over are known by (a link, `artifact:<id>`). Never shown. */
    files?: string[];
    /** In a direct message: the Gmail conversation the call wrote a draft or a mail in. The game builds the link. */
    gmail?: string;
}

/** unknown: the call went out and no answer came back, so it may have run (#1692). waiting: a card waits for the person's OK (#2061). */
export type StepState = 'running' | 'done' | 'failed' | 'unknown' | 'waiting';

export interface ShownStep {
    doing: string;
    done: string;
    detail?: string;
    state: StepState;
    /** The same call with the same detail ran earlier in this reply. */
    again?: boolean;
    note?: string;
    kind?: StepKind;
    /**
     * How long it took, in whole milliseconds (#2061). Never a fraction: Matrix refuses an event with a number that is not a
     * whole one (canonical JSON, room version 6 and later), and a refused edit leaves the line spinning for good.
     */
    ms?: number;
    /** What it sent and got back (#2061). */
    shows?: StepLine[];
    /** The chat message of the file this step made: tapping the step goes to it. */
    open?: string;
    /** The Gmail conversation of the draft or mail this step wrote: "Open in Gmail". */
    gmail?: string;
}

/** What the `universe.steps` field carries. */
export interface StepsField {
    v: 1;
    /** working: steps are running. done: the answer came. stopped: the reply failed part-way. */
    state: 'working' | 'done' | 'stopped';
    /** The line itself: what runs now while working, the summary once done. */
    line: string;
    /** When the first step started, for the clock while working. */
    startedAt: number;
    /** Once the reply is over: how long the steps took in all, in whole milliseconds (#2061; never a fraction, see `ms`). */
    tookMs?: number;
    steps: ShownStep[];
}

const DETAIL_MAX = 60;
/** A tool server's own title is shown whole (the game wraps it); this only stops a runaway one. */
const TITLE_MAX = 150;
const NOTE_MAX = 80;
/** Arguments worth showing, in order: what the call is about. */
const DETAIL_KEYS = ['prompt', 'query', 'q', 'search', 'url', 'title', 'topic', 'text', 'description', 'name'];
/** Never shown, whatever they hold. */
const PRIVATE_KEY = /key|token|secret|password|passwd|auth|cookie|session|email|phone/i;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
/** A long unbroken run of letters and digits with both: what keys and tokens look like, not words. */
const TOKEN_LIKE = /(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}/;

/** Our own tools that are work the person waits for. Moving around the map stays out of the line. */
const OWN_STEPS: Record<string, (args: Record<string, unknown>) => Omit<ToolStep, 'id'>> = {
    read_web_page: (args) => {
        const where = pageName(args.url);
        return { doing: where ? `Reading ${where}` : 'Reading a page', done: 'Read a page', detail: shown(args.url), group: 'page', kind: 'read' };
    },
    [MAKE_ARTIFACT_TOOL]: (args) => ({ doing: 'Making an artifact', done: 'Made an artifact', detail: shown(args.title), group: 'make_artifact', kind: 'write' }),
    // Finding an artifact from earlier in the chat ("make the buttons bigger"): a lookup the person waits for like any other (game #2173)
    [LIST_ARTIFACTS_TOOL]: () => ({ doing: 'Looking for an artifact', done: 'Looked for an artifact', group: 'list_artifacts', kind: 'search' }),
    // A real file (.md, .csv, .xlsx) for the chat: "Made a file", with its name under it
    [MAKE_FILE_TOOL]: (args) => ({ doing: 'Making a file', done: 'Made a file', detail: shown(args.name), group: 'make_file', kind: 'write' }),
    [CHANGE_ARTIFACT_TOOL]: (args) => ({ doing: 'Changing an artifact', done: 'Changed an artifact', detail: shown(args.title), group: 'change_artifact', kind: 'write' }),
    // Another Brick for this person (game #1996): "Made Recipe Brick", with what it is for under it. A suggestion is
    // never a step: its card says it.
    [MAKE_BRICK_TOOL]: (args) => {
        const name = shown(args.name);
        return { doing: name ? `Making ${name}` : 'Making a Brick', done: name ? `Made ${name}` : 'Made a Brick', detail: asDetail(shown(args.line)), group: `make_brick:${name ?? ''}`, kind: 'write' };
    },
    // A note to the Universe team (mock "Brick reports inbox"): "Sent to the Universe team", with its title under it
    [REPORT_TOOL]: () => ({ doing: 'Sending to the Universe team', done: 'Sent to the Universe team', group: 'send_to_universe_team', kind: 'write' }),
    // Forgetting something about the person (game #2003): "Forgot", with their own words under it
    [FORGET_MEMORY_TOOL]: (args) => ({ doing: 'Forgetting', done: 'Forgot', detail: shown(args.about), group: 'forget_memory', kind: 'write' }),
    // A job on the Brick's own computer (game #2000)
    [COMPUTER_TOOL]: (args) => ({ doing: 'Starting its computer, this takes a minute', done: 'Worked on its computer', detail: shown(args.job), group: 'computer', kind: 'write' }),
    // Reading its computer's jobs ("how is it going?"). Its controls (pause, cancel...) are no step: the fixed line under the reply says what each did, and a question is not a step taken
    [COMPUTER_JOBS_TOOL]: () => ({ doing: 'Checking its computer', done: 'Checked its computer', group: 'computer_jobs', kind: 'read' }),
    // A reminder the person asked for (game #2002): "Set a reminder", with what it says under it. Reading what is kept is never a step.
    [SET_REMINDER_TOOL]: (args) => ({ doing: 'Setting a reminder', done: 'Set a reminder', detail: shown(args.text), group: 'set_reminder', kind: 'write' }),
    // A briefing, a watch or a goal the person asked for: what it is, with their words under it
    [SET_BRIEFING_TOOL]: (args) => ({ doing: 'Setting a briefing', done: 'Set a briefing', detail: shown(args.text), group: 'set_briefing', kind: 'write' }),
    [SET_WATCH_TOOL]: (args) => ({ doing: 'Setting a watch', done: 'Set a watch', detail: shown(args.text), group: 'set_watch', kind: 'write' }),
    [SET_GOAL_TOOL]: (args) => ({ doing: 'Setting a goal', done: 'Set a goal', detail: shown(args.text), group: 'set_goal', kind: 'write' }),
    [CHANGE_TASK_TOOL]: (args) => {
        const [doing, done] =
            args.action === 'snooze' ? ['Snoozing a reminder', 'Snoozed a reminder'] : args.action === 'run_now' ? ['Running it now', 'Ran it now'] : args.action === 'cancel' ? ['Stopping it', 'Stopped it'] : args.action === 'pause' ? ['Pausing it', 'Paused it'] : args.action === 'resume' ? ['Resuming it', 'Resumed it'] : args.action === 'close' ? ['Closing it', 'Closed it'] : args.action === 'keep_going' ? ['Keeping it going', 'Kept it going'] : ['Changing it', 'Changed it'];
        return { doing, done, group: `change_task:${String(args.action ?? '')}`, kind: 'write' };
    },
};

/** A Brick's line under its step: "Keeps your mum's recipes" reads "keeps your mum's recipes" there. */
function asDetail(line: string | undefined): string | undefined {
    return line && /^[A-Z][a-z]/.test(line) ? line[0].toLowerCase() + line.slice(1) : line;
}

/** How a group reads in the summary, by count. Groups without one say "<done> 3 times". */
const OWN_GROUPS: Record<string, (count: number) => string> = {
    page: (n) => (n === 1 ? 'Read 1 page' : `Read ${n} pages`),
    make_artifact: (n) => (n === 1 ? 'Made an artifact' : `Made ${n} artifacts`),
    make_file: (n) => (n === 1 ? 'Made a file' : `Made ${n} files`),
    change_artifact: (n) => (n === 1 ? 'Changed an artifact' : `Changed an artifact ${n} times`),
};

/** The line once every call has finished and the answer is being written. */
export const WRITING_LINE = 'Writing the answer';

/** What a tool with no usable name reads as. */
const NO_NAME = 'Use a tool';

/** Whether the line shows this tool: the bot's tool servers, and our own tools above. */
export function showsAsStep(name: string, fromToolServer: boolean): boolean {
    // An Instant App run is work the person waits for, and the steps line is where "checking" shows
    return fromToolServer || name in OWN_STEPS || isInstantTool(name);
}

/**
 * A call in plain words. A tool server's own title for the tool is used when it gave one, else its name tidied up
 * ("generate_music" reads "Generate music"), after "Using" and "Used" so it never reads as an order. The words stay
 * the tool server's: "Used Generate music 6 times".
 */
export function describeStep(call: { id: string; name: string; arguments?: unknown }, title?: string, appName?: string): ToolStep {
    const args = parseArgs(call.arguments);
    const own = OWN_STEPS[call.name];
    if (own && !title) return { id: call.id, ...own(args) };
    // A batch call ("run these tools") is named by what its tools do, once its arguments are complete (game #2131)
    const batch = describeBatch(args, appName);
    if (batch) {
        const kinds = batch.calls.map((inner) => kindOf(actionName(inner.slug, appName)));
        return {
            id: call.id,
            doing: `Using ${batch.title}`,
            done: `Used ${batch.title}`,
            group: `tool:${call.name}`,
            kind: kinds.includes('write') ? 'write' : kinds.includes('search') ? 'search' : 'read',
            byActions: true,
        };
    }
    // The provider's name never shows in a tool's title
    const words = withoutProvider(oneLine(title, TITLE_MAX) ?? tidyName(instantSlugOf(call.name))) || NO_NAME;
    const named = words !== NO_NAME;
    return {
        id: call.id,
        doing: named ? `Using ${words}` : 'Using a tool',
        done: named ? `Used ${words}` : 'Used a tool',
        detail: detailOf(args),
        group: `tool:${call.name}`,
        kind: kindOf(`${call.name} ${title ?? ''}`),
    };
}

/**
 * A tool server's tool by its words: searching and reading are told apart, anything else makes something. Whole words
 * only, so "upload", "spreadsheet" and "payload" are not mistaken for loading or reading.
 */
export function kindOf(words: string): StepKind {
    const parts = words
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter(Boolean);
    // The first word that is a known verb says what the tool does: "create list" makes something, "list labels" reads
    for (const part of parts) {
        if (/^(search|find|lookup|query|queries)/.test(part)) return 'search';
        if (/^(read|fetch|open|scrape|browse|load)/.test(part) || part === 'list' || part === 'get') return 'read';
        if (WRITE_VERBS.test(part)) return 'write';
    }
    return 'write';
}

/** Verbs that make or change something. Only used to stop a later "list" or "get" noun from turning a write into a read. */
const WRITE_VERBS = /^(create|add|send|update|delete|remove|post|write|insert|set|make|generate|upload|reply|forward|move|archive|edit|modify|patch|put|share|invite|schedule|book|cancel|draft|publish|rename|copy|save|import|export|trigger|run|start|stop|merge|close|reopen|assign|label|tag|mark|trash|restore|clear|reset|submit|approve|reject|accept|decline)$/;

/** "generate_music" and "generateMusic" read "Generate music". */
export function tidyName(name: string): string {
    const words = name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_\-.]+/g, ' ')
        .trim()
        .toLowerCase();
    return words ? words[0].toUpperCase() + words.slice(1) : NO_NAME;
}

/** How a tool's result ended, from the shapes our tools and tool servers answer with. */
export function resultOf(id: string, result: unknown, name?: string): ToolStepResult {
    if (result && typeof result === 'object' && !Array.isArray(result)) {
        const r = result as Record<string, unknown>;
        // A make or change cut off at the reply's length limit: said in the person's words, never the model's instruction to build it in parts
        if (r.cutOff === true && (name === MAKE_ARTIFACT_TOOL || name === CHANGE_ARTIFACT_TOOL)) {
            return { id, ok: false, done: cutOffStepDone(name), note: CUT_OFF_STEP_NOTE };
        }
        // A file made with make_file cut off the same way: nothing was sent
        if (r.cutOff === true && name === MAKE_FILE_TOOL) return { id, ok: false, done: "Couldn't finish the file", note: 'Too long for one reply. Nothing was sent' };
        // A card is waiting for someone's OK: nothing ran, so the step must not read "Used ..." (#1657)
        if (r.status === 'waiting_for_ok') return { id, ok: false, waiting: true, note: 'Waiting for your OK. Nothing ran yet' };
        // Forgetting that removed nothing (asked which memory they mean, a question, already gone): the step must not read
        // "Forgot" while the memory is still there (game #2020)
        if (Array.isArray(r.forgotten) && r.forgotten.length === 0 && !r.error) {
            return { id, ok: false, noChange: true, done: 'Forgot nothing yet', note: r.unclear === true ? 'Asked which one. Nothing forgotten yet' : 'Nothing was forgotten' };
        }
        // A note to the Universe team that did not go (the day's limit, Orbit away, enough for one reply): never "Sent" (mock "Brick reports inbox")
        if (r.sent === false && r.uncertain === true) return { id, ok: false, unknown: true, note: 'Not confirmed' };
        if (r.sent === false && !r.error) return { id, ok: false, note: 'Not sent' };
        if (r.error || r.success === false || r.isError === true) {
            const why = typeof r.error === 'string' ? r.error : typeof r.message === 'string' ? r.message : undefined;
            // A tool server call that may have run is not a failure; a cancelled turn stays as it was
            const unknown = r.outcome === 'uncertain' && r.cancelled !== true;
            return { id, ok: false, ...(unknown ? { unknown } : {}), note: noteOf(why) };
        }
    }
    return { id, ok: true };
}

/**
 * The steps of one reply, kept by whoever shows them. Steps are only ever added, so the line keeps its order, and a
 * result only changes the step it belongs to.
 */
export class ReplySteps {
    private steps: Array<ToolStep & { state: StepState; again?: boolean; note?: string; began: number; ms?: number; shows?: StepLine[]; files?: string[]; open?: string; gmail?: string }> = [];
    private state: StepsField['state'] = 'working';
    private endedAt: number | undefined;
    readonly startedAt: number;

    constructor(now = Date.now()) {
        this.startedAt = Math.round(now);
    }

    get size(): number {
        return this.steps.length;
    }

    start(steps: ToolStep[], now = Date.now()): void {
        for (const step of steps) {
            // A call is announced when it begins and again when its arguments are complete: the second time only
            // fills in what it is about
            const begun = this.steps.find((s) => s.id === step.id && s.state === 'running');
            if (begun) {
                // A batch call announced before its tools were known has the provider's title: it takes its real name now
                if (step.byActions && !begun.byActions) {
                    Object.assign(begun, { doing: step.doing, done: step.done, kind: step.kind, byActions: true });
                }
                if (!begun.detail && step.detail) {
                    begun.detail = step.detail;
                    if (this.steps.some((s) => s !== begun && s.group === begun.group && s.detail === begun.detail)) begun.again = true;
                }
                continue;
            }
            // Only a call about something can be seen to repeat: two calls without a detail may differ
            const again = !!step.detail && this.steps.some((s) => s.group === step.group && s.detail === step.detail);
            this.steps.push({ ...step, state: 'running', began: now, ...(again ? { again } : {}) });
        }
    }

    finish(results: ToolStepResult[], now = Date.now()): boolean {
        let changed = false;
        for (const result of results) {
            const step = this.steps.find((s) => s.id === result.id && s.state === 'running');
            if (!step) continue;
            step.state = result.ok || result.noChange ? 'done' : result.waiting ? 'waiting' : result.unknown ? 'unknown' : 'failed';
            step.ms = msBetween(step.began, result.at ?? now);
            if (result.shows?.length) step.shows = result.shows;
            if (result.note) step.note = result.note;
            if (result.done) step.done = result.done;
            if (result.detail && !step.detail) step.detail = result.detail;
            if (result.ok && result.files?.length) step.files = result.files;
            if (result.ok && result.gmail) step.gmail = result.gmail;
            changed = true;
        }
        return changed;
    }

    /**
     * A file reached the chat as `eventId`: the step that made it opens to it. The first file of a step is the one it opens to.
     * True when a step changed, so the line is sent again.
     */
    link(keys: string[], eventId: string): boolean {
        // The first step still waiting: the same file or artifact can have been handed over by more than one call
        const step = this.steps.find((s) => !s.open && s.files?.some((key) => keys.includes(key)));
        if (!step) return false;
        step.open = eventId;
        return true;
    }

    /** The answer came: anything still running counts as done, since its result was used. */
    end(now = Date.now()): void {
        for (const step of this.steps) {
            if (step.state !== 'running') continue;
            step.state = 'done';
            step.ms = msBetween(step.began, now);
        }
        this.state = 'done';
        this.endedAt = now;
    }

    /** The reply failed part-way: what didn't finish stays unfinished. */
    stop(now = Date.now()): void {
        for (const step of this.steps) {
            if (step.state !== 'running') continue;
            step.state = 'failed';
            step.ms = msBetween(step.began, now);
        }
        this.state = 'stopped';
        this.endedAt = now;
    }

    field(): StepsField {
        return {
            v: 1,
            state: this.state,
            line: hideSecrets(this.state === 'working' ? this.liveLine() : summaryOf(this.steps)),
            startedAt: this.startedAt,
            ...(this.endedAt !== undefined && this.state !== 'working' ? { tookMs: msBetween(this.startedAt, this.endedAt) } : {}),
            // Every word a step carries is read through the secret hider once more here, where the field is made: a detail or a line that came from a tool's
            // answer or arguments by any route never shows part of a key, token or login code
            steps: this.steps.map(({ doing, done, detail, state, again, note, kind, ms, shows, open, gmail }) => ({
                doing: hideSecrets(doing),
                done: hideSecrets(done),
                ...(detail ? { detail: hideSecrets(detail) } : {}),
                state,
                ...(again ? { again } : {}),
                ...(note ? { note: hideSecrets(note) } : {}),
                ...(kind ? { kind } : {}),
                ...(ms !== undefined ? { ms } : {}),
                ...(open ? { open } : {}),
                ...(gmail ? { gmail } : {}),
                ...(shows ? { shows: shows.map((line) => ({ ...line, text: hideSecrets(line.text), ...(line.label ? { label: hideSecrets(line.label) } : {}) })) } : {}),
            })),
        };
    }

    /** The plain text other chat apps show. */
    text(): string {
        const field = this.field();
        const failed = field.steps.filter((s) => s.state === 'failed').length;
        const unknown = field.steps.filter((s) => s.state === 'unknown').length;
        const waiting = field.steps.filter((s) => s.state === 'waiting').length;
        if (field.state === 'working') return `${field.line}…`;
        return `${field.line}${failed ? ` · ${failed} didn't work` : ''}${unknown ? ` · ${unknown} no answer` : ''}${waiting ? ` · ${waiting} waiting for your OK` : ''}`;
    }

    /**
     * What runs now: the newest running step (the game shows its detail and how many are done beside it). Once every
     * call has finished, the bot is writing its answer, so the line stops saying "Using".
     */
    private liveLine(): string {
        const running = this.steps.filter((s) => s.state === 'running').at(-1);
        if (running) return running.doing;
        return this.steps.length ? WRITING_LINE : '';
    }
}

/** "Read 1 page · Used Generate music 6 times": every group that worked at least once, in the order it first ran. */
export function summaryOf(steps: Array<{ group?: string; done: string; state: StepState }>): string {
    const groups = new Map<string, { done: string; count: number }>();
    for (const step of steps) {
        if (step.state !== 'done') continue;
        // Steps of one group that ended with different words (a memory removal that forgot, and one that found nothing to forget)
        // are counted apart: one label over a count of both would say something that only some of them did
        const base = step.group ?? step.done;
        const key = OWN_GROUPS[base] ? base : `${base}|${step.done}`;
        const group = groups.get(key);
        if (group) group.count++;
        else groups.set(key, { done: step.done, count: 1 });
    }
    const parts = [...groups.entries()].map(([key, { done, count }]) =>
        OWN_GROUPS[key] ? OWN_GROUPS[key](count) : count > 1 ? `${done} ${count} times` : done
    );
    if (parts.length) return parts.join(' · ');
    // Nothing worked: the line only counts, and says how many didn't work beside it
    return steps.length === 1 ? '1 step' : `${steps.length} steps`;
}

/** Whole milliseconds between two moments, never below zero: a whole number, so Matrix takes the event that carries it. */
function msBetween(from: number, to: number): number {
    return Math.max(0, Math.round(to - from));
}

function parseArgs(raw: unknown): Record<string, unknown> {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw !== 'string' || !raw.trim()) return {};
    try {
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

function detailOf(args: Record<string, unknown>): string | undefined {
    for (const key of DETAIL_KEYS) {
        const found = Object.keys(args).find((k) => k.toLowerCase() === key);
        if (found && !PRIVATE_KEY.test(found)) {
            const value = shown(args[found]);
            if (value) return value;
        }
    }
    return undefined;
}

/**
 * A detail as others in the chat may see it (nearby chat shows it to everyone there): links keep only where they go,
 * without sign-in parts, queries or fragments, and a value carrying an email address or a token-like string is not
 * shown at all.
 */
function shown(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const bare = bareLinks(value);
    if (EMAIL.test(bare) || TOKEN_LIKE.test(bare)) return undefined;
    return oneLine(bare);
}

/** Links keep only where they go: no sign-in parts, query or fragment. */
function bareLinks(value: string): string {
    return value.replace(/\bhttps?:\/\/\S+/gi, (link) => {
        try {
            const url = new URL(link);
            return `${url.protocol}//${url.host}${url.pathname === '/' ? '' : url.pathname}`;
        } catch {
            return '';
        }
    });
}

/** Keys whose values are never shown, even to the person whose reply it is. */
const SECRET_KEY = /key|token|secret|password|passwd|auth|cookie|session/i;
/** The words of a name besides `code` that make it a code to sign in with (`postal_code`, `status_code` and `promo_code` are not). */
const LOGIN_CODE_WORDS = new Set(['login', 'signin', 'sign', 'verification', 'verify', 'confirmation', 'security', 'recovery', 'backup', 'onetime', 'twofactor', 'twostep', 'sms', 'reset', 'access', 'otp', 'totp', 'mfa', '2fa', 'pass']);
/** Whether an argument's name says it is a login code (`login_code`, `verificationCode`, `otp`, `2fa`, `mfa_code`, `pin`): its value is never shown, like a password. */
function isLoginCodeKey(key: string): boolean {
    const words = key
        .replace(/([a-z\d])([A-Z])/g, '$1_$2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
    if (words.some((word) => word === 'otp' || word === 'totp' || word === '2fa' || word === 'mfa' || word === 'pin' || word === 'passcode')) return true;
    if (words.includes('code') && (words.some((word) => LOGIN_CODE_WORDS.has(word)) || /onetime|twofactor|twostep/.test(words.join('')))) return true;
    // One word with the name run together (`logincode`, `verificationcode`)
    return words.some((word) => word.endsWith('code') && word.length > 4 && LOGIN_CODE_WORDS.has(word.slice(0, -4)));
}
/** An argument the step never shows: a key, token or password, or a code to sign in with. */
const isHiddenArgument = (key: string): boolean => SECRET_KEY.test(key) || isLoginCodeKey(key);
const LINES_MAX = 6;
const LINE_TEXT_MAX = 160;

/** One argument or result as a plain line: words, numbers and short lists, never a block of JSON. */
function plainValue(value: unknown, key?: string): string | undefined {
    // A bare `code` that holds only digits (4 to 10) is read as a code to sign in with, not program code or a country code; `postal_code` and the like are other names
    if (key !== undefined && key.toLowerCase() === 'code' && (typeof value === 'number' || typeof value === 'string') && /^\d{4,10}$/.test(String(value).trim())) return undefined;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
        const parts = value.map((item) => (typeof item === 'string' || typeof item === 'number' ? plainValue(item, key) : undefined));
        return parts.length > 0 && parts.every((part) => part !== undefined) ? oneLine(parts.join(', '), LINE_TEXT_MAX) : undefined;
    }
    if (typeof value !== 'string') return undefined;
    // A string that holds JSON is data, and may hold a password under a key we cannot see
    if (/^\s*[[{]/.test(value)) return undefined;
    const bare = bareLinks(value);
    if (TOKEN_LIKE.test(bare)) return undefined;
    // A label in capitals reads as a word ("INBOX" is "Inbox"); anything else ("USD", a code, an answer) stays as it ran
    return oneLine(key !== undefined && readsAsWords(key) ? plainWords(bare) : bare, LINE_TEXT_MAX);
}

/** What a tool's answer says when it is plain text; an answer that is data (JSON) says nothing here. */
function plainAnswer(result: unknown): string | undefined {
    const items = Array.isArray(result) ? result : [result];
    for (const item of items) {
        const text = typeof item === 'string' ? item : item && typeof item === 'object' && (item as Record<string, unknown>).type === 'text' ? (item as Record<string, unknown>).text : undefined;
        if (typeof text !== 'string') continue;
        const trimmed = text.trim();
        if (!trimmed) continue;
        return /^[[{]/.test(trimmed) ? undefined : plainValue(trimmed);
    }
    return undefined;
}

/**
 * What a call sent and got back, as labelled plain lines for a step opened in a direct message (#2061). Only the person
 * whose reply it is reads this, so an address stays; a key, token or password never does, and data (JSON) is never shown.
 * What the tool answered is left out unless `resultIsSafeToShow` says its answer is an explicit safe summary.
 */
export function stepDetails(rawArgs: unknown, result?: unknown, resultIsSafeToShow = false, appName?: string): StepLine[] | undefined {
    const lines: StepLine[] = [];
    const args = parseArgs(rawArgs);
    const batch = describeBatch(args, appName);
    // A batch call shows what each of its tools was asked; the model's own notes on it are never shown
    const shownArgs = batch ? batchExtras(args) : args;
    if (batch) {
        batch.calls.forEach((inner, index) => {
            if (lines.length >= LINES_MAX) return;
            const parts: string[] = [];
            for (const [key, value] of Object.entries(inner.args)) {
                if (isHiddenArgument(key)) continue;
                const text = plainValue(value, key);
                if (text) parts.push(`${plainLabel(tidyName(key))} ${text}`);
            }
            lines.push({ label: batch.names[index], text: parts.length ? oneLine(parts.join(' · '), LINE_TEXT_MAX) ?? 'Nothing to fill in' : 'Nothing to fill in' });
        });
    }
    for (const [key, value] of Object.entries(shownArgs)) {
        if (lines.length >= LINES_MAX) break;
        if (isHiddenArgument(key)) continue;
        const text = plainValue(value, key);
        if (text) lines.push({ label: plainLabel(tidyName(key)), text });
    }
    // A tool server's answer is its own words and can carry a password or a code in plain text, so it is shown only for a tool
    // whose answer is known to be a safe summary (none of the tool servers' tools are, for now)
    const answer = resultIsSafeToShow ? plainAnswer(result) : undefined;
    if (answer) lines.push({ label: 'Result', text: answer });
    return lines.length ? lines : undefined;
}

/** What a mail, sheet, page or file is called, among a call's inputs. */
const NAME_KEYS = ['subject', 'sheet_name', 'sheetname', 'spreadsheet_name', 'spreadsheetname', 'page_name', 'pagename', 'page_title', 'pagetitle', 'file_name', 'filename'];

/**
 * The name an App call is about: a mail's subject, a sheet's, page's or file's name, from the call's own inputs (a batch call: the first of
 * its actions that has one). For a direct message only: in nearby chat everyone would read it.
 */
export function namedIn(rawArgs: unknown): string | undefined {
    const args = parseArgs(rawArgs);
    const batch = batchCalls(args);
    for (const inputs of batch ? batch.map((call) => call.args) : [args]) {
        for (const key of NAME_KEYS) {
            const found = Object.keys(inputs).find((k) => k.toLowerCase() === key);
            const value = found ? shown(inputs[found]) : undefined;
            if (value) return value;
        }
    }
    return undefined;
}

/** Gmail actions that leave a conversation the person can open. */
const GMAIL_WRITES = /^GMAIL_(CREATE_EMAIL_DRAFT|UPDATE_DRAFT|SEND_DRAFT|SEND_EMAIL|REPLY_TO_THREAD)$/i;
/** Gmail's own ids for a conversation or a message: what its web address takes. A draft's own id ("r-12…") is not one. */
const GMAIL_ID = /^[0-9a-f]{12,20}$/i;

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The conversation one Gmail answer names, wherever it wraps it; never one of an action that failed. */
function gmailIdIn(answer: unknown): string | undefined {
    let value = answer;
    if (Array.isArray(value)) value = value.map(record).find((item) => item.type === 'text')?.text;
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch {
            return undefined;
        }
    }
    const top = record(value);
    if (top.successful === false || top.success === false || top.error) return undefined;
    const data = record(top.data ?? top.response_data ?? top);
    const inner = record(data.response_data ?? data);
    const message = record(inner.message);
    return [message.threadId, inner.threadId, message.id, inner.id].find((id): id is string => typeof id === 'string' && GMAIL_ID.test(id));
}

/** The Gmail conversation a call wrote in (the last one, when a batch wrote several), from what Gmail answered. */
export function gmailOf(name: string, result: unknown): string | undefined {
    if (GMAIL_WRITES.test(name)) return gmailIdIn(result);
    let found: string | undefined;
    for (const { slug, response } of batchRecords(result)) if (GMAIL_WRITES.test(slug)) found = gmailIdIn(response) ?? found;
    return found;
}

function oneLine(value: unknown, max = DETAIL_MAX): string | undefined {
    if (typeof value !== 'string') return undefined;
    // No part of a key, token or code in what a step shows (a tool's own words reach the chat's steps line): hidden before it is cut to length
    const line = hideSecrets(value).replace(/\s+/g, ' ').trim();
    if (!line) return undefined;
    const chars = Array.from(line);
    return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : line;
}

function pageName(url: unknown): string | undefined {
    if (typeof url !== 'string') return undefined;
    try {
        return new URL(url).hostname.replace(/^www\./, '') || undefined;
    } catch {
        return undefined;
    }
}

/** A failure in a few words: the tool's own message, without links (they can carry tokens) or our prefix. */
function noteOf(why: string | undefined): string | undefined {
    if (!why) return undefined;
    const words = why.replace(/^(?:MCP )?tool error:\s*/i, '').replace(/\bhttps?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
    return oneLine(words, NOTE_MAX);
}
