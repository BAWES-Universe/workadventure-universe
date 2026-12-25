/**
 * One seamless Brick. The Brick that answers the chat does the work: the computer's terminal, files, browser and screen are its own
 * tools. No second agent, no job note.
 *
 * The loop holds these itself, whatever the model does:
 *  - a new message joins before the next step, and every tool call looks first: an action decided before the message is not run;
 *  - Stop ends the work and what it started, and that work never starts again by itself;
 *  - from Take over until Hand back nothing runs, though messages are still answered; after it the Brick carries on;
 *  - nothing is said about a song that was not measured, no page goes out that was not opened as it is now.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { headerSize, sniffType } from '../../services/ImageThumbnail';
import type { AIStreamChunk } from '../types';
import { backedOnly, describe, givenBy, type Backing, type Measured, unsupported } from './facts';
import { COMPUTER_TOOLS, HANDS_RULES, HANDS_TOOLS } from './tools';
import {
    StepRefused,
    ModelResting,
    type ComputerStep,
    type EndedWhy,
    type HandsChat,
    type HandsFile,
    type HandsModel,
    type HandsRecord,
    type StepAction,
    type StepComputer,
    type RecordEntry,
    type StepRefusal,
    type Turn,
    HELD_CLICK_EXIT,
    type HeldClick,
    CLICK_DOES,
    type ClickDoes,
    type HandsExtras,
    type AppAnswer,
    FOR_THEM,
    type ForThem,
} from './types';
import { ComputerCallsRefused } from './books';

export interface Attachment {
    name: string;
    bytes: Buffer;
}

export interface Incoming {
    id: string;
    at: number;
    text: string;
    files: Attachment[];
    /** Its entry in the record. */
    n: number;
}

/** What the person has not handed back, told to a model that asks for the computer meanwhile. */
const STILL_THEIRS =
    'the computer is still with them: you asked them in, and they have not handed it back or answered. Say what is new in words if it matters, then end your turn';
const NOT_YET_BACK = 'Universe did not answer just now, so the computer is not yours yet: try this again in a moment';

/** Words on their way to the person. */
interface Outgoing {
    id: string;
    text: string;
    files: HandsFile[];
}

export type Mark = 'changed course' | 'answered and carried on' | 'kept for afterwards';

export type StopKind = 'stopped' | 'paused' | 'taken over';

/** The lines the loop says itself. */
export interface LoopWords {
    stopped: string;
    modelFailed: string;
    stepLimit: string;
    /** Said after words that had to lose a sentence nothing backs. */
    notMeasured: string;
    /** The job's record has no room left. */
    recordFull: string;
    /** Something broke in the work, several times over. */
    broke: string;
}

export const WORDS: LoopWords = {
    stopped: 'Stopped. What I was doing is not finished.',
    modelFailed: 'I could not reach the model, so this is not finished.',
    stepLimit: 'I reached my step limit and saved where I was.',
    notMeasured: '(I left out what I had not measured.)',
    broke: 'Something went wrong on my side, so this is not finished. Write to me and I carry on.',
    recordFull: 'This has run very long, so I stopped here. What I made is still on the computer. Say go on and I carry on.',
};
export const STOPPED = WORDS.stopped;

export interface BrickHandsOptions {
    model: HandsModel;
    computer: StepComputer;
    record: HandsRecord;
    chat: HandsChat;
    /** What it can do besides its computer (Apps, memory), as in a reply. */
    extra?: HandsExtras;
    /** The tools, notes and instructions made again for a new message: an App connected or turned off and the time of day are seen. */
    refresh?: () => Promise<{ extra?: HandsExtras; instructions?: string }>;
    /** The Brick's own instructions; the computer's rules follow them. */
    instructions?: string;
    words?: LoopWords;
    /** Most characters of tool results kept whole in what the model reads; older ones are set aside to a note that points to the record. */
    roomChars?: number;
    maxSteps?: number;
    /** Programs put on the computer to measure a song and to open a page as a person would. */
    scripts?: { measureSong: string; openPage: string };
    /** A later session: what was said and which files came or were made is read back from the record. */
    remembers?: boolean;
    /** What was said in this chat before, when this loop begins in the middle of a conversation. */
    history?: readonly Turn[];
    /** The file facts of earlier jobs for this person: what was put or made on the computer, where from, and what was measured. */
    earlier?: readonly RecordEntry[];
    /** How long a question before a click waits: the rule for a job nobody answers. */
    answerWithin?: () => number;
    /** Put before every step id: a server that takes a job up never uses an id an earlier one did. */
    stepPrefix?: string;
    /** The bytes of a file a message came with, from Universe's copy, after a restart. */
    refetch?: (name: string, sha256: string) => Promise<Buffer | null>;
    /** How long a computer may take to start, and the first pause before something is asked again. */
    timing?: { wakeMs?: number; retryMs?: number };
}

type LoopTurn = Turn & { picture?: string; record?: number };

interface Answer {
    content: string;
    reasoning: string;
    calls: { id: string; name: string; arguments: string }[];
    cut: boolean;
    truncated?: boolean;
    error?: string;
    /** `refused`: the same request would be turned down again. `down`: worth asking again. */
    failed?: 'refused' | 'down' | 'no';
    /** The Brick stopped replying: the line it says instead. */
    resting?: string;
}

/** A command left running in the background. */
interface Job {
    step: string;
    done: boolean;
    output: string;
    told: boolean;
    call: string;
    /** The Brick was waiting for it when a message came: it is unfinished work, not something left running. */
    awaited: boolean;
    exit?: number;
    unknowns: number;
}

interface Page {
    path: string;
    files: string[];
    song?: string;
    checks: number;
    problems: string[];
    /** Checksums of the page and its files as they were checked. */
    sums: string;
    sent: boolean;
    /** It already worked and was repaired once more for its looks: that happens once. */
    touched?: boolean;
}

/** How long the person waits before the loop reminds the model to make something of what it knows. */
const STUDY_MS = 60_000;
/** Said to the Brick when the person it asked in hands the computer back. */
const PAUSE_OVER =
    'The work was paused while you waited for them, and nobody handed anything back. The computer is yours again: look at the screen, and if the step still needs them, ask them again.';
const HANDED_BACK =
    'They have handed the computer back after you asked them in. Look at the screen to see what they did, then carry on with what you were doing. Do not ask for the same thing again unless the screen shows it is still needed.';
const PICTURES_KEPT = 4;
/** A page is checked when made and after each of at most two repairs. */
const MOST_CHECKS = 3;
const SOUND = /\.(mp3|wav|m4a|ogg|flac|aac)$/i;
/** How long one look at a running command waits for it to end. */
const LOOK_SECONDS = 20;
/** One piece of a file that is read, and the most one written file may be: what the computer's step door takes. */
const GET_PIECE = 360_000;
export const PUT_MOST = 25 * 1024 * 1024;
/** The most one step may write; a larger file goes in several. */
export const PUT_PART = 1024 * 1024;
/** Orbit's longest wake: two account calls and the margins around them. */
const WAKE_MS = 5 * 60_000;
const RETRY_MS = 1_000;
/** How often the same step id is asked again when its answer is lost. */
const LOST_TRIES = 4;
/** How often an "unknown" is looked at again before the model hears it. */
const UNKNOWN_LOOKS = 3;
/** A first word does not wait longer than this for the files that came with a message. */
const FIRST_WORD_MS = 2_500;
/** Providers refuse large pictures (Claude's API: 5 MB each, 8000 pixels a side), and a refused one would stay in the talk. */
const PICTURE_MOST = 1.5 * 1024 * 1024;
const PICTURE_SIDE_MOST = 8000;
const MODEL_TRIES = 3;
/** Then it is tried at longer pauses, in multiples of the first: half a minute, two minutes, eight minutes. */
const LONG_PAUSES = [30, 120, 480];
/** Words are held back this often for one message; then they go without what is not backed. */
const MOST_HOLDS = 2;
/** The chat is tried this often, at pauses that double; then again later, and before anything else is said. */
const SEND_TRIES = 4;
/** After a page changed under a yes this often, the person presses it themselves. */
const MOST_CHANGES = 2;
/** When the computer's own rule is not known. */
const ANSWER_WITHIN_MS = 30 * 60_000;
/** An error of the loop itself is tried again this often before it waits for the person's next message. */
const ERROR_TRIES = 3;
/** One piece of a record entry read again. */
const ENTRY_PIECE = 12_000;
const TOOLS_DIR = '.universe/hands-tools';
/** Calls that can change what a look shows. */
const CHANGES = new Set(['run', 'write_file', 'make_page', 'repair_page', 'browser']);

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
export const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** A file's name as it goes into a path and into the talk: nothing in it can look like a line or a message mark of its own. */
const safeName = (name: string): string =>
    basename(name)
        .replace(/[^\p{L}\p{M}\p{N} ._()-]+/gu, '_')
        .slice(-200) || 'file';

/** What the computer's card says a step is for when the model did not say: never the last step's words for another kind of work. */
const STEP_WORDS: Record<string, string> = {
    run: 'Running a command',
    write_file: 'Writing a file',
    measure_song: 'Measuring the song',
    make_page: 'Making the page',
    repair_page: 'Fixing the page',
    browser: 'Using the browser',
};
/** The most Orbit keeps of a step's words. */
const CARD_WORDS_MOST = 200;
const cardWords = (tool: string, doing: unknown): string =>
    Array.from(typeof doing === 'string' && doing.trim() ? doing.trim() : (STEP_WORDS[tool] ?? ''))
        .slice(0, CARD_WORDS_MOST)
        .join('');

/** Stop, Pause or Take over (or the job going elsewhere) came before the computer answered. */
class Interrupted extends Error {
    constructor() {
        super('interrupted by the person');
    }
}

class TooLarge extends Error {
    constructor(readonly bytes: number) {
        super('the file is too large');
    }
}
const clip = (s: string): string => (s.length > 20_000 ? `${s.slice(0, 10_000)}\n[... ${s.length - 20_000} characters left out ...]\n${s.slice(-10_000)}` : s);

function parses(args: string): boolean {
    if (!args.trim()) return true;
    try {
        JSON.parse(args);
        return true;
    } catch {
        return false;
    }
}

/** What a command came to, in words the model cannot mistake. */
function told(step: ComputerStep | null, ended: StopKind | null): string {
    const prefix =
        ended === 'taken over'
            ? 'INTERRUPTED before it finished, because the person took over the screen. '
            : ended === 'paused'
              ? 'INTERRUPTED before it finished, because the person paused the work. '
              : ended === 'stopped'
                ? 'STOPPED by the person before it finished. '
                : step?.timedOut
                  ? 'It ran out of the time given and was ended. For something longer, use background. '
                  : step?.never
                    ? 'It never ran: nothing of it reached the computer. It can be done again. '
                    : step?.state === 'unknown'
                      ? 'Whether this ran to its end could not be told. Check the real state before doing it again. '
                      : step?.state === 'cut'
                        ? 'ENDED before it finished. '
                        : '';
    if (!step) return prefix.trim();
    return `${prefix}exit ${step.exitCode ?? 'unknown'}\n${clip(step.stdout ?? '')}${step.stderr ? `\n[stderr]\n${clip(step.stderr)}` : ''}`;
}

const MAY_HAVE = 'It may have gone through: look before you do it again.';

const written = (text: string, files: HandsFile[]) => ({ text, files: files.map((f) => ({ name: f.name, sha256: f.sha256, bytes: f.bytes.length })) });

/** What the browser said about a click it held back. */
function heldClick(said: string | undefined): (HeldClick & { mark: string }) | null {
    try {
        const { ask, what, where, mark, total, filled } = JSON.parse(said ?? '') as Record<string, unknown>;
        if ((ask !== 'pay' && ask !== 'send' && ask !== 'submit') || typeof mark !== 'string') return null;
        return {
            kind: ask,
            what: String(what),
            where: String(where),
            mark,
            ...(Array.isArray(total) && total.length ? { total: total.map(String) } : {}),
            ...(Array.isArray(filled) && filled.length
                ? { filled: filled.map((pair) => [String((pair as unknown[])[0]), String((pair as unknown[])[1])] as [string, string]) }
                : {}),
        };
    } catch {
        return null;
    }
}

export class BrickHands {
    private readonly inbox: Incoming[] = [];
    private readonly messages: LoopTurn[] = [];
    private readonly unmarked = new Set<string>();
    private readonly jobs = new Map<string, Job>();
    private call = new AbortController();
    /** Whatever the loop is waiting for on the computer right now: Stop, Pause and Take over end each wait at once. */
    private readonly waits = new Set<AbortController>();
    private control: 'go' | StopKind | 'gone' = 'go';
    /** How often Stop, Pause or Take over was pressed: what was decided or begun before a press does not run after it. */
    private halts = 0;
    /** Stops and closes alone: a call outside the computer goes on while the person holds the screen or has paused. */
    private stops = 0;
    private extra: HandsExtras | undefined;
    private instructions: string | undefined;
    /** Something has been taken in since this loop was made: what it was made with is no longer the newest. */
    private taken = false;
    private readonly apps = new Set<AbortController>();
    /** Words a call left that are the answer as they stand (reply cards). */
    private answerWords: string | null = null;
    /** A pause or take over the model has not been told the end of yet. */
    private interrupted: { how: 'paused' | 'taken over'; from: string; why?: string } | null = null;
    /** Why the stop or pause that holds now is not the person's button. */
    private why: EndedWhy | undefined;
    private wakers: (() => void)[] = [];
    private running: Promise<void> | null = null;
    /** Pictures the last calls asked to see, put into the talk after those calls' results. */
    private shots: { of: string; url: string }[] = [];
    private readonly copies = new Set<Promise<void>>();
    private readonly news: string[] = [];
    /** What the person asked in the work that is going on now. */
    private asked: string[] = [];
    private stoppedAt = 0;
    /** The exact calls the person stopped: they do not run again by themselves. */
    private readonly stopped = new Set<string>();
    private current: { call: string } | null = null;
    private readonly measured = new Map<string, Promise<Measured>>();
    private readonly known: Measured[] = [];
    private readonly pages = new Map<string, Page>();
    private steps: number;
    private prepared: Promise<void> | null = null;
    /** The model cannot see pictures. */
    private blind: boolean;
    /** How much of the talk the model has accepted. */
    private accepted = 0;
    private readonly texts = new Map<string, string>();
    /** Messages marked "kept for afterwards" that were not taken up again yet. */
    private readonly kept: string[] = [];
    /** The work stopped because the model could not answer: it is still to do. */
    private unfinished = false;
    /** The person was asked to step in, and has neither handed back nor written. */
    private asking = false;
    /** Universe still holds the computer for them: they answered in words and it has not taken that yet, or they have not answered. */
    private handedOver = false;
    /** Messages counted as a reply by this loop. Said twice (after a restart) it is still one reply. */
    private readonly counted = new Set<string>();
    private takingBack: Promise<void> | null = null;
    private holds = 0;
    /** The last message the loop has read, by its entry in the record: what `rest` covers. */
    private readUpTo = 0;
    private ranOut = false;
    /** Clicks whose page changed after a yes, by what was named. A message starts the count again. */
    private readonly changed = new Map<string, number>();
    /** Why the model was last called: each step it leads to is counted under it. */
    private doing = 'start';
    /** Words the chat would not take yet. While there are any, the work is not at rest. */
    private readonly unsent: Outgoing[] = [];
    private errors = 0;
    /** The computer said it is starting, and no step has been taken since. */
    private starting = false;
    /** Set while one of the model's own calls runs; `left` once the Brick stopped waiting for it, so nothing of it is sent after. */
    private readonly tooling = new AsyncLocalStorage<{ left: boolean }>();

    constructor(private readonly options: BrickHandsOptions) {
        this.blind = options.model.sees === false;
        this.extra = options.extra;
        this.instructions = options.instructions;
        // Step ids are never used twice, also after a restart: they are counted from the record
        this.steps = options.record.entries.filter((e) => e.kind === 'step').length;
        // What was measured before is still known, by checksum
        for (const e of options.record.entries) {
            if (e.kind !== 'measured') continue;
            const found = e as unknown as Measured;
            this.known.push(found);
            this.measured.set(found.sha256, Promise.resolve(found));
        }
        this.messages.push(...(options.history ?? []).map((turn) => ({ ...turn })));
        // One line a path: a page written thirty times is one file
        const files = new Map<string, string>();
        for (const e of options.earlier ?? []) {
            if (e.kind === 'file') files.set(String(e.path), `${String(e.path)} (sha256 ${String(e.sha256)}), from ${String(e.from)}, ${e.at}`);
            if (e.kind !== 'measured' || this.measured.has(String(e.sha256))) continue;
            const found = e as unknown as Measured;
            this.known.push(found);
            this.measured.set(found.sha256, Promise.resolve(found));
        }
        if (files.size)
            this.messages.push({
                role: 'user',
                content: `(from the system, not the person) From earlier work for this person, these were put on your computer:\n${[...files.values()].join('\n')}\nLook before you say they are still there.`,
            });
        if (options.remembers)
            this.messages.push({
                role: 'user',
                content: `(from the system, not the person) Your computer slept and this is a later session. From your record of this chat:\n${this.recall()}\nCommands and pages you had open may be gone. The disk was kept: look before you say what is on it.`,
            });
    }

    get working(): boolean {
        return this.running !== null;
    }

    /** It asked its person to step in on the computer and waits for them. */
    get waitingForThem(): boolean {
        return this.asking;
    }

    /** Universe still holds the computer for them, whether or not they have answered in words. */
    get stillTheirs(): boolean {
        return this.handedOver;
    }

    /** The messages counted since the work last came to rest: those the work going on now answers. */
    get answering(): string[] {
        const { entries } = this.options.record;
        const rested = entries.map((e) => e.kind).lastIndexOf('rest');
        const from = rested < 0 ? 0 : Number(entries[rested].upTo ?? 0);
        return entries.flatMap((e) => (e.kind === 'message' && typeof e.ref === 'string' && e.n > from && this.counted.has(e.ref) ? [e.ref] : []));
    }

    /** A command it started is still running: the computer is in use, whatever else is the matter. */
    get commandRunning(): boolean {
        return [...this.jobs.values()].some((job) => !job.done);
    }

    /** Work is under way: going on now, or held by the person (Stop, Take over). Work that only keeps its job for a while is not. */
    get underWay(): boolean {
        return this.running !== null || this.asking || this.control === 'paused' || this.control === 'taken over';
    }

    /** A message from the person. It is written down at once; the loop picks it up before its next step. */
    say(text: string, files: Attachment[] = [], ref?: string): string {
        const id = `m${randomUUID().slice(0, 6)}`;
        const n = this.options.record.add('message', {
            id,
            text,
            files: files.map((f) => ({ name: f.name, sha256: sha256(f.bytes), bytes: f.bytes.length })),
            ...(ref ? { ref } : {}),
        });
        const message = { id, at: Date.now(), text, files, n };
        this.inbox.push(message);
        this.answeredInWords();
        // A long answer is stopped for a new message; a running command is not
        this.call.abort();
        this.wake();
        this.start();
        return message.id;
    }

    /**
     * Word from the system: what became of a card, or that an App was connected. `kept` is all the record keeps of it. `wake`: the
     * Brick has something to say or do about it now; otherwise it is read with the next thing.
     */
    hear(text: string, kept: string, wake: boolean): void {
        this.options.record.add('news', { text: kept });
        this.news.push(text);
        if (!wake) return;
        this.wake();
        this.start();
    }

    /** This server lets the job go: nothing more is said or done here, and nothing is written as finished. */
    close(): void {
        this.control = 'gone';
        this.call.abort();
        this.cutApps();
        for (const wait of this.waits) wait.abort('gone');
        this.wake();
        this.options.model.settle?.();
    }

    /** Nothing more happens here: the job is another server's, it is over, or its record is full. */
    get over(): boolean {
        return this.control === 'gone';
    }

    /** It ended because its record has no room left. */
    get filled(): boolean {
        return this.control === 'gone' && this.ranOut;
    }

    /** Words the chat has not taken yet. */
    get unheard(): boolean {
        return this.unsent.length > 0;
    }

    /** What was said here and never read, for the loop that takes over. */
    unread(): { text: string; files: Attachment[] }[] {
        return this.inbox.splice(0).map(({ text, files }) => ({ text, files }));
    }

    idle(): Promise<void> {
        return this.running ?? Promise.resolve();
    }

    /** Nothing is being done, asked for or waiting to go out: the computer's job can end. */
    get resting(): boolean {
        return !this.running && !this.asking && !this.unfinished && this.unsent.length === 0 && this.inbox.length === 0 && this.copies.size === 0 && this.control === 'go';
    }

    /** Work is still to do and nothing is doing it: the model is down, the loop broke, or the chat would not take the words. */
    get stalled(): boolean {
        return !this.running && (this.unfinished || this.unsent.length > 0) && this.control === 'go';
    }

    /** Stop, Pause and Take over never wait for the model. */
    stop(how: StopKind = 'stopped', why?: EndedWhy): void {
        if (this.control === 'gone') return;
        // Nothing to stop: nothing is written down as stopped, and the next message starts as usual
        if (how === 'stopped' && !this.running && !this.unfinished && !this.asking) {
            if (this.held) {
                this.control = 'go';
                this.interrupted = null;
                this.why = undefined;
            }
            return;
        }
        this.options.record.add('control', { how, ...(why ? { why: why.told } : {}) });
        if (how === 'stopped') this.asking = this.handedOver = false;
        this.control = how;
        this.why = why;
        this.halts++;
        if (how === 'stopped') {
            this.cutApps();
            this.stoppedAt = Date.now();
            this.interrupted = null;
        } else this.interrupted ??= { how, from: new Date().toISOString(), why: why?.told };
        this.call.abort();
        if (how === 'stopped' && this.current) this.stopped.add(this.current.call);
        for (const wait of this.waits) wait.abort(how);
        for (const job of this.jobs.values()) {
            if (job.done) continue;
            job.done = true;
            job.told = how === 'stopped';
            job.output = told(null, how);
            if (how === 'stopped') this.stopped.add(job.call);
            void this.end(job.step);
        }
        this.wake();
        // Work that waited to be carried on is stopped too, and said to be
        if (how === 'stopped' && !this.running) this.start();
    }

    /** The computer is another one now, or has rested: it is made ready again before the next step. */
    renew(): void {
        this.prepared = null;
    }

    /** Hand back, or the end of a pause. */
    carryOn(): void {
        if (this.control !== 'taken over' && this.control !== 'paused') return;
        const paused = this.control === 'paused';
        this.control = 'go';
        this.why = undefined;
        // The computer may have rested meanwhile: it is made ready again
        this.prepared = null;
        this.options.record.add('control', { how: 'carry on' });
        this.wake();
        // A hand back, or the end of a pause: either way the computer is the Brick's again
        this.handedOver = false;
        if (!this.asking) return;
        // It had asked them in and ended its turn: the work goes on now
        this.asking = false;
        this.news.push(paused ? PAUSE_OVER : HANDED_BACK);
        this.start();
    }

    /** Asked in, they took the computer and handed it back before anybody looked: the same as a hand back that was seen. */
    handedBack(): void {
        if (!this.asking || this.control !== 'go') return;
        this.control = 'taken over';
        this.carryOn();
    }

    /** Asked in, they wrote instead of taking the computer: it is the Brick's again before its next step. */
    private answeredInWords(): void {
        if (!this.asking || this.takingBack || this.control === 'taken over') return;
        this.takingBack = this.takeBack().then(() => {
            this.asking = false;
            this.takingBack = null;
        });
    }

    private async takeBack(): Promise<void> {
        const taken = await Promise.resolve(this.options.chat.takeBack?.()).catch(() => false);
        if (taken !== false) this.handedOver = false;
    }

    /** Before anything is asked of the computer: it is the Brick's. A take back Universe missed is tried again here. */
    private async theirs(): Promise<void> {
        await this.takingBack;
        if (!this.handedOver) return;
        if (this.asking) throw new StepRefused('starting', STILL_THEIRS);
        for (let attempt = 1; attempt <= 3 && this.handedOver; attempt++) {
            await this.takeBack();
            if (this.handedOver) await this.rest(this.retryMs * attempt);
        }
        if (this.handedOver) throw new StepRefused('starting', NOT_YET_BACK);
    }

    private async askForPerson(args: Record<string, unknown>): Promise<string> {
        const { chat, record } = this.options;
        const waitingFor = FOR_THEM.find((one) => one === args.for) ?? 'answer';
        if (this.held) return 'The computer is with them already: tell them what you need.';
        if (this.inbox.length > 0) return 'Not asked: a new message arrived first. Read it, then decide again.';
        const checked = this.heldBack(String(args.text ?? ''));
        if (checked.why.length > 0) return `Not asked. ${checked.why.join(' ')} Correct it or say you are not sure, and ask again.`;
        if (!(await this.tell(checked.say, []))) return 'The chat did not take it yet. It goes again by itself: do not send it a second time.';
        const ask: ForThem = {
            waitingFor,
            ...(waitingFor === 'details' && args.what && args.where ? { what: String(args.what), where: String(args.where) } : {}),
        };
        // Set before it is handed over: what Orbit says from then on is this wait, not a take over
        this.asking = true;
        const handed = await chat.handOver?.(ask).catch(() => false);
        if (!handed) {
            this.asking = false;
            return 'They were told, but the computer could not be marked as waiting for them: say in one line that they can tap Watch, then Take over, and hand it back when done.';
        }
        this.handedOver = true;
        record.add('asked', { ...ask });
        return 'asked. The computer is theirs to take: end your turn without a word. You go on when they hand it back or write.';
    }

    private start(): void {
        if (this.running) return;
        this.options.record.add('work', {});
        let failed = false;
        this.running = this.work()
            .then(() => void (this.errors = 0))
            .catch((error: unknown) => {
                // Broken off, not finished: it is still to do
                failed = true;
                this.unfinished = true;
                this.options.record.add('failed', { error: error instanceof Error ? error.message : String(error) });
            })
            .finally(() => {
                this.running = null;
                this.atRest();
                if (this.control === 'gone') return;
                // It goes quiet, and says so once
                if (failed && ++this.errors >= ERROR_TRIES) {
                    if (this.errors === ERROR_TRIES) void this.tell((this.options.words ?? WORDS).broke, []).catch(() => undefined);
                    return;
                }
                // A message that came as the work was ending is not left lying; after an error there is a pause first,
                // and nothing starts again that was stopped or finished in it
                if (failed) setTimeout(() => this.unfinished && this.start(), this.retryMs).unref?.();
                else if (this.inbox.length > 0) this.start();
            });
    }

    /** At rest: a restart finds nothing to carry on. A job that went elsewhere is that server's to say. */
    private atRest(): void {
        if (this.control === 'gone' || this.asking || this.unfinished || this.unsent.length > 0) return;
        this.options.record.add('rest', { upTo: this.readUpTo });
        this.options.model.settle?.();
        this.asked = [];
    }

    private wake(): void {
        for (const waker of this.wakers.splice(0)) waker();
    }

    /** Ends at the next message, Stop, Pause, Take over or Hand back. */
    private woken(): Promise<void> {
        return new Promise((resolve) => this.wakers.push(resolve));
    }

    /**
     * The job is taken up after a restart. What the record holds is brought back: what was asked and not finished, what was
     * pressed, the commands left running, the files still to copy and words that may not have arrived. Unfinished work goes on.
     * `now` is what Orbit says of the job: a button pressed while this server was down is only there, and it wins.
     */
    async takeUp(steps: { stepId: string; kind: string; state: string }[], now?: 'go' | 'asked' | StopKind): Promise<void> {
        // The server restarted while the person was asked in: it goes on waiting for them
        if (now === 'asked') this.asking = this.handedOver = true;
        const entries = [...this.options.record.entries];
        const rested = entries.map((e) => e.kind).lastIndexOf('rest');
        const after = entries.slice(rested + 1);
        this.readUpTo = rested < 0 ? 0 : Number(entries[rested].upTo ?? 0);
        // A Stop ends what came before the press, not what was written before it was said
        const stop = after.filter((e) => e.kind === 'control' && e.how === 'stopped').pop();
        const cut = stop?.n ?? 0;
        const announced = !!stop && after.some((e) => e.kind === 'stopped' && e.n > cut);
        const open = entries.filter((e) => e.kind === 'message' && e.n > Math.max(this.readUpTo, cut));
        const live = after.filter((e) => e.n > cut);
        // A message nobody finished with is work, whether or not the word that work began was written
        const unfinished = open.length > 0 || (!stop && after.some((e) => e.kind === 'work'));
        const asked = open.length > 0 || !unfinished ? open : entries.filter((e) => e.kind === 'message').slice(-1);
        for (const e of asked) {
            this.asked.push(String(e.text));
            this.texts.set(String(e.id), String(e.text));
            this.readUpTo = Math.max(this.readUpTo, e.n);
        }
        for (const e of live) if (e.kind === 'mark' && e.mark === 'kept for afterwards') this.kept.push(this.texts.get(String(e.id)) ?? String(e.id));
        const press = live.filter((e) => e.kind === 'control').pop();
        if (press?.how === 'paused' || press?.how === 'taken over') {
            this.control = press.how;
            this.interrupted = { how: press.how, from: press.at, ...(press.why ? { why: String(press.why) } : {}) };
        }
        if (now === 'paused' || now === 'taken over') {
            this.control = now;
            this.interrupted ??= { how: now, from: new Date().toISOString() };
        } else if (now === 'go' && this.held) this.control = 'go';
        for (const step of steps) if (step.kind === 'run' && (step.state === 'running' || step.state === 'unknown')) this.keep(step.stepId, false);
        const running = [...this.jobs.keys()];
        this.messages.push({
            role: 'user',
            content: `(from the system, not the person) The server you run on restarted${unfinished ? ' while you were working' : ''}. From your record of this chat:\n${this.recall()}\n${unfinished ? `What they asked is not finished yet: ${this.asked.map((a) => `“${a}”`).join(' and ')}. Carry on with it. ` : ''}${running.length ? `Commands that may still be running: ${running.join(', ')}; look with check. ` : ''}Check the real state before you do anything again.`,
        });
        await this.sendAgain(after);
        this.copyAgain([...new Set([...open, ...live])]);
        // Stop was pressed and never said: it is said now
        if ((stop && !announced) || now === 'stopped') {
            this.options.record.add('stopped', {});
            this.options.model.settle?.();
            await this.tell((this.options.words ?? WORDS).stopped, []);
        }
        if (unfinished && now !== 'stopped' && now !== 'asked' && (this.control as string) !== 'gone') this.start();
        // A message that came meanwhile has the loop going: it is not at rest
        else if (!this.running) this.atRest();
    }

    /** Words written down as going out and never as sent: sent again under the same id, which the chat shows once. */
    private async sendAgain(since: readonly RecordEntry[]): Promise<void> {
        for (const e of since) {
            if (e.kind !== 'sending' || since.some((o) => o.kind === 'sent' && o.id === e.id)) continue;
            const files: HandsFile[] = [];
            try {
                for (const file of e.files as { name: string; sha256: string }[]) {
                    const path = [...this.options.record.entries].reverse().find((o) => o.kind === 'file' && o.sha256 === file.sha256)?.path;
                    const bytes = path ? await this.get(String(path)) : undefined;
                    if (!bytes || sha256(bytes) !== file.sha256) throw new Error(`${file.name} is not on the computer as it was`);
                    files.push({ name: file.name, bytes, sha256: file.sha256 });
                }
                await this.deliver({ id: String(e.id), text: String(e.text), files });
            } catch (error) {
                this.news.push(
                    `Your message “${String(e.text)}” may not have reached them (${error instanceof Error ? error.message : String(error)}). Send it again if it still holds.`,
                );
            }
        }
    }

    /** Files that came with a message and never got to the computer are fetched from Universe again. */
    private copyAgain(since: readonly RecordEntry[]): void {
        const { refetch, record } = this.options;
        for (const e of since) {
            if (e.kind !== 'message') continue;
            const missing = (e.files as { name: string; sha256: string }[]).filter(
                (file) => !record.entries.some((o) => o.kind === 'file' && o.from === `message ${String(e.id)}` && o.sha256 === file.sha256),
            );
            for (const file of missing) {
                const late: Promise<void> = (async () => {
                    const bytes = await refetch?.(file.name, file.sha256).catch(() => null);
                    this.news.push(
                        bytes && sha256(bytes) === file.sha256
                            ? await this.copy({ id: String(e.id), at: Date.parse(e.at), text: '', files: [], n: e.n }, { name: file.name, bytes })
                            : `Attachment ${safeName(file.name)} of ${String(e.id)} is NOT on your computer, and it could not be fetched again. Ask them to send it again.`,
                    );
                    this.copies.delete(late);
                    this.wake();
                })();
                this.copies.add(late);
            }
        }
    }

    private recall(): string {
        const how: Record<string, string> = { stopped: 'Stop: that work is over', 'taken over': 'Take over', paused: 'Pause' };
        const unknown = 'it may have gone through: look before you do it again';
        const ends: Record<string, string> = {
            done: 'it answered',
            not_sent: 'nothing was done',
            asked: 'a card asked them first, and nothing was done then',
            unknown,
        };
        const done = new Map(this.options.record.entries.filter((e) => e.kind === 'app_done').map((e) => [String(e.id), String(e.how)]));
        return this.options.record.entries
            .flatMap((e) => {
                if (e.kind === 'app_started') return [`${e.at} you called ${e.tool}: ${ends[done.get(String(e.id)) ?? 'unknown'] ?? unknown}`];
                if (e.kind === 'message') return [`${e.at} the person: ${e.text} ${JSON.stringify(e.files)}`];
                if (e.kind === 'sent') return [`${e.at} you: ${e.text} ${JSON.stringify(e.files)}`];
                if (e.kind === 'news') return [`${e.at} ${e.text}`];
                if (e.kind === 'file') return [`${e.at} file ${e.path} (sha256 ${e.sha256}) from ${e.from}`];
                if (e.kind === 'control') return [`${e.at} the person pressed ${how[String(e.how)] ?? 'Hand back'}`];
                return [];
            })
            .join('\n');
    }

    /** The person has the screen, or paused: nothing runs on the computer. */
    private get held(): boolean {
        return this.control === 'paused' || this.control === 'taken over';
    }

    /** What ended something that was on its way. */
    private endedBy(): StopKind {
        if (this.control !== 'go' && this.control !== 'gone') return this.control;
        return this.interrupted?.how ?? 'stopped';
    }

    /** Why a call decided before the person pressed something does not run. */
    private notRun(): string {
        const how = this.endedBy();
        return `Not run: the person ${how === 'taken over' ? 'took over the screen' : how === 'paused' ? 'paused the work' : 'pressed Stop'}.`;
    }

    // ---- The computer ----

    private nextStep(kind: string): string {
        const id = `${this.options.stepPrefix ?? ''}s${++this.steps}`;
        this.options.record.add('step', { id, what: kind });
        return id;
    }

    /** What the computer refused changes what the loop may do. */
    private refused(reason: StepRefusal): void {
        if (reason === 'person_has_it') {
            if (this.control === 'go') this.stop('taken over');
        } else if (reason === 'paused') {
            if (this.control === 'go') this.stop('paused');
        } else if (
            this.control !== 'stopped' &&
            (reason === 'superseded' || reason === 'not_running' || reason === 'finish_pending' || reason === 'not_found')
        ) {
            // Another server has the work now, or it is over: this loop does nothing more
            this.control = 'gone';
            this.call.abort();
            this.cutApps();
            for (const wait of this.waits) wait.abort('gone');
            this.wake();
        }
    }

    private get retryMs(): number {
        return this.options.timing?.retryMs ?? RETRY_MS;
    }

    private rest(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    /** What is waited for, unless Stop, Pause or Take over comes first. */
    private async unlessPressed<T>(waited: Promise<T>): Promise<T> {
        const wait = new AbortController();
        this.waits.add(wait);
        const pressed = new Promise<never>((_resolve, reject) => wait.signal.addEventListener('abort', () => reject(new Interrupted()), { once: true }));
        try {
            return await Promise.race([waited, pressed]);
        } finally {
            this.waits.delete(wait);
        }
    }

    /**
     * One step, asked for until the computer says how it stands. A computer that is starting is waited for, and a lost answer is
     * asked for again under the same id, which starts nothing a second time.
     */
    private async door(id: string, action: StepAction): Promise<ComputerStep> {
        const halts = this.halts;
        const since = Date.now();
        const wake = this.options.timing?.wakeMs ?? WAKE_MS;
        let lost = 0;
        const call = this.tooling.getStore();
        await this.theirs();
        for (;;) {
            if (this.halts !== halts || this.control !== 'go') throw new Interrupted();
            if (call?.left) throw new StepRefused('starting');
            try {
                const step = await this.unlessPressed(this.options.computer.step(id, action, this.doing));
                this.starting = false;
                // Asked for again while the first request is still on its way: it is not answered yet
                if (step.state !== 'running' || (action.kind !== 'put' && action.kind !== 'setup') || Date.now() - since > wake) return step;
                await this.unlessPressed(this.rest(this.retryMs));
            } catch (error) {
                if (error instanceof Interrupted) throw error;
                if (error instanceof StepRefused) {
                    if (error.reason === 'starting' && Date.now() - since < wake) {
                        if (!this.starting) {
                            this.starting = true;
                            this.wake();
                        }
                        // The model's own call does not keep a message waiting for a computer that has not taken it
                        if (call && this.inbox.length > 0) {
                            call.left = true;
                            throw error;
                        }
                        await this.unlessPressed(this.rest(this.retryMs));
                        continue;
                    }
                    this.refused(error.reason);
                    throw error;
                }
                if (++lost >= LOST_TRIES) return { state: 'unknown' };
                await this.unlessPressed(this.rest(this.retryMs * lost));
            }
        }
    }

    /**
     * For one of the model's own calls: a message ends its wait for a computer that is still starting. What is waited for goes on
     * by itself; nothing more of the call is sent.
     */
    private unlessMessaged<T>(waited: Promise<T>): Promise<T> {
        const call = this.tooling.getStore();
        if (!call) return waited;
        return new Promise<T>((resolve, reject) => {
            let over = false;
            const look = () => {
                if (over) return;
                if (this.starting && this.inbox.length > 0) {
                    call.left = true;
                    reject(new StepRefused('starting'));
                } else this.wakers.push(look);
            };
            look();
            waited.then(resolve, reject).finally(() => (over = true));
        });
    }

    /** The computer is made ready once: its sign-in for code, and the programs that measure and look. */
    private ready(): Promise<void> {
        // Made ready for everyone who needs it, so it is nobody's own call
        this.prepared ??= this.tooling
            .exit(async () => {
                const made = async (action: StepAction) => {
                    const step = await this.door(this.nextStep(action.kind), action);
                    if (step.state !== 'done') throw new Error('the computer could not be made ready');
                };
                await made({ kind: 'setup' });
                const { scripts } = this.options;
                if (!scripts) return;
                for (const [name, source] of [
                    ['measure-song.mjs', scripts.measureSong],
                    ['open-page.mjs', scripts.openPage],
                ] as const)
                    await made({ kind: 'put', path: `${TOOLS_DIR}/${name}`, data: Buffer.from(source).toString('base64') });
            })
            .catch((error) => {
                this.prepared = null;
                throw error;
            });
        return this.unlessMessaged(this.prepared);
    }

    private async step(action: StepAction): Promise<ComputerStep> {
        await this.takingBack;
        await this.ready();
        return this.door(this.nextStep(action.kind), action);
    }

    /**
     * Ends a command and what it started. Nobody waits for it: "Stopped" is said at once. Where Orbit's own Stop or take over
     * already did it, it refuses, and that is fine. A command that had not reached the computer yet is ended when it has.
     */
    private async end(step: string): Promise<void> {
        for (let attempt = 1; attempt <= 3; attempt++) {
            const id = this.nextStep('end');
            const answer = await this.options.computer
                .step(id, { kind: 'end', of: step })
                .catch((error: unknown) => (error instanceof StepRefused && error.reason !== 'starting' ? ('refused' as const) : null));
            if (answer === 'refused' || (answer?.state === 'done' && !answer.missing)) return;
            await this.rest(this.retryMs * attempt);
        }
        this.options.record.add('failed', { error: `the command of step ${step} could not be ended` });
    }

    /** A command that goes on by itself from here: the Brick is told when it ends. */
    private keep(step: string, awaited: boolean): { id: string; job: Job } {
        const id = `j${step.replace(/s/, '')}`;
        const job: Job = { step, done: false, output: '', told: false, call: this.current?.call ?? '', awaited, unknowns: 0 };
        this.jobs.set(id, job);
        return { id, job };
    }

    private settle(job: Job, step: ComputerStep): void {
        job.done = true;
        job.exit = step.exitCode;
        job.output = told(step, null);
        this.wake();
    }

    /**
     * Starts a command (or one browser action) and waits for it to end, however long that takes. Stop, Pause and Take over end it at
     * once. A message ends only the waiting, and only where the model itself asked for the command: it goes on as a job.
     */
    private async finish(
        action: StepAction & { kind: 'run' | 'browser' },
        answerable = false,
    ): Promise<{ step: ComputerStep | null; ended: StopKind | null; job?: string }> {
        const halts = this.halts;
        try {
            await this.ready();
        } catch (error) {
            if (error instanceof Interrupted) return { step: null, ended: this.endedBy() };
            throw error;
        }
        const wait = new AbortController();
        this.waits.add(wait);
        const aborted = new Promise<null>((resolve) => wait.signal.addEventListener('abort', () => resolve(null), { once: true }));
        let over = false;
        const messaged = new Promise<'message'>((resolve) => {
            const look = () => {
                if (over || !answerable) return;
                if (this.inbox.length > 0) resolve('message');
                else this.wakers.push(look);
            };
            look();
        });
        try {
            if (this.control !== 'go' || this.halts !== halts) return { step: null, ended: this.endedBy() };
            const id = this.nextStep(action.kind);
            const first = this.door(id, action);
            first.catch(() => undefined);
            let step = await Promise.race([first, aborted, messaged]);
            // A command the computer has not taken yet does not become a job: it is not run at all, and is asked for again
            const call = this.tooling.getStore();
            if (step === 'message' && this.starting && call) {
                call.left = true;
                throw new StepRefused('starting');
            }
            let unknown = 0;
            while (step !== null && step !== 'message' && !wait.signal.aborted) {
                if (step.state === 'unknown' && unknown < UNKNOWN_LOOKS) {
                    unknown++;
                    await Promise.race([this.rest(this.retryMs), aborted]);
                    if (wait.signal.aborted) break;
                } else if (step.state !== 'running') break;
                const look = this.door(this.nextStep('check'), { kind: 'check', of: id, waitSeconds: LOOK_SECONDS });
                look.catch(() => undefined);
                step = await Promise.race([look, aborted, messaged]);
            }
            if (wait.signal.aborted) {
                void this.end(id);
                const why = wait.signal.reason as StopKind | 'gone';
                return { step: null, ended: why === 'gone' ? 'stopped' : why };
            }
            if (step === 'message') {
                const { id: name, job } = this.keep(id, true);
                first.then(
                    (result) => {
                        if (!job.done && result.state !== 'running' && result.state !== 'unknown') this.settle(job, result);
                    },
                    () => undefined,
                );
                return { step: null, ended: null, job: name };
            }
            return { step, ended: null };
        } finally {
            over = true;
            this.waits.delete(wait);
        }
    }

    /** A command of the loop's own, to its end; what it printed. Throws when it did not run. */
    private async command(command: string, timeoutSeconds = 120): Promise<ComputerStep> {
        const { step, ended } = await this.finish({ kind: 'run', command, timeoutSeconds });
        if (ended || !step) throw new Error(`the check was interrupted${ended === 'stopped' ? ' by Stop' : ''}`);
        return step;
    }

    private async put(path: string, bytes: Buffer): Promise<string> {
        if (bytes.length > PUT_MOST) throw new Error('the file is too large to write this way');
        const want = sha256(bytes);
        const upload = `u${randomUUID().slice(0, 8)}`;
        let step: ComputerStep;
        let offset = 0;
        do {
            const data = bytes.subarray(offset, offset + PUT_PART);
            const last = offset + data.length >= bytes.length;
            const part = bytes.length > PUT_PART ? { upload, offset, ...(last ? { sha256: want } : {}) } : {};
            step = await this.step({ kind: 'put', path, data: data.toString('base64'), ...part });
            offset += data.length;
        } while (step.state === 'done' && offset < bytes.length);
        if (step.state !== 'done' || step.sha256 !== want) throw new Error('the copy does not match what was sent');
        return want;
    }

    private async get(path: string, most = Number.POSITIVE_INFINITY): Promise<Buffer> {
        const parts: Buffer[] = [];
        for (let offset = 0; ; offset += GET_PIECE) {
            const step = await this.step({ kind: 'get', path, offset, length: GET_PIECE });
            if (step.state !== 'done') throw new Error(step.missing ? `there is no file ${path}` : `cannot read ${path}`);
            if ((step.size ?? 0) > most) throw new TooLarge(step.size ?? 0);
            const part = Buffer.from(step.data ?? '', 'base64');
            parts.push(part);
            if (part.length < GET_PIECE) return Buffer.concat(parts);
        }
    }

    private async sums(paths: string[]): Promise<string> {
        const step = await this.command(`sha256sum -- ${paths.map(quote).join(' ')} | cut -d' ' -f1`);
        const lines = (step.stdout ?? '').trim();
        if (step.exitCode !== 0 || lines.split('\n').length !== paths.length) throw new Error(step.stderr?.trim() || 'a file is missing');
        return lines;
    }

    // ---- Messages and files ----

    /** Copies one attachment, three times at most, and says what is true about it. */
    private async copy(message: Incoming, file: Attachment): Promise<string> {
        const name = safeName(file.name);
        const path = `inbox/${message.id}/${name}`;
        let problem = '';
        for (let attempt = 1; attempt <= 3; attempt++) {
            // Nothing is put on the computer while the person holds it or has paused: the copy goes on after
            while (this.held) await this.woken();
            const halts = this.halts;
            try {
                const sum = await this.put(path, file.bytes);
                this.options.record.add('file', { path, sha256: sum, from: `message ${message.id}` });
                // A song is measured as soon as it is there, so nobody waits for it later
                if (SOUND.test(path) && this.options.scripts) void this.measure(path, sum).catch(() => undefined);
                return `Attachment ${name} of ${message.id}: copied to your computer at ${path} and checked (sha256 ${sum}).`;
            } catch (error) {
                problem = error instanceof Error ? error.message : String(error);
                this.options.record.add('copy_failed', { name, attempt, problem });
                // A press during the copy is not a failure of the copy
                if (this.halts !== halts && (this.control as string) !== 'stopped') attempt--;
                // A computer that did not start was waited for already
                else if (this.control !== 'go' || file.bytes.length > PUT_MOST || (error instanceof StepRefused && error.reason === 'starting')) break;
            }
        }
        return `Attachment ${name} of ${message.id}: received, but copying it to your computer failed (${problem}). It is NOT on your computer; Universe still has it.`;
    }

    private async receive(message: Incoming, joining = false): Promise<void> {
        const lines = [`[message ${message.id}] ${message.text}`];
        for (const file of message.files) {
            const before = this.options.record.entries
                .flatMap((e) => (e.kind === 'message' && e.id !== message.id ? (e.files as { name: string; sha256: string }[]) : []))
                .reverse()
                .find((f) => f.name === file.name);
            if (before)
                lines.push(
                    before.sha256 === sha256(file.bytes)
                        ? `Attachment ${safeName(file.name)} is the very same file as the earlier one with this name.`
                        : `Attachment ${safeName(file.name)} is a DIFFERENT file from the earlier one with the same name: nothing measured or made from that one holds for this one.`,
                );
        }
        const results: (string | undefined)[] = [];
        let copying: Promise<void> = Promise.resolve();
        for (const [i, file] of message.files.entries())
            copying = copying.then(async () => {
                results[i] = await this.copy(message, file);
            });
        // A small file is there at once; big ones or a sleeping computer must not hold up the first word. One wait for all of them
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([this.unlessPressed(copying).catch(() => undefined), new Promise((resolve) => (timer = setTimeout(resolve, FIRST_WORD_MS)))]);
        clearTimeout(timer);
        const waiting: number[] = [];
        for (const [i, file] of message.files.entries()) {
            const result = results[i];
            if (result) {
                lines.push(result);
                continue;
            }
            waiting.push(i);
            lines.push(
                `Attachment ${safeName(file.name)}: received by Universe. ${this.held ? 'It is copied once the person lets you use the computer again' : 'Your computer is still starting or copying'}, so it is NOT on your computer yet. You will be told when it is there and checked; until then tell the person you have started, and wait by ending your turn.`,
            );
        }
        if (waiting.length > 0) {
            const late: Promise<void> = copying.then(() => {
                this.news.push(waiting.map((i) => results[i]).join('\n'));
                this.copies.delete(late);
                this.wake();
            });
            this.copies.add(late);
        }
        if (joining) lines.push('(from the system: this arrived while you work. Deal with it in this answer, quickly; the rest of the work comes after.)');
        this.messages.push({ role: 'user', content: lines.join('\n') });
    }

    private async remake(): Promise<void> {
        if (this.inbox.length === 0 && this.news.length === 0) return;
        const first = !this.taken;
        this.taken = true;
        if (first || !this.options.refresh) return;
        try {
            // Stop is not kept waiting for it
            const made = await this.unlessPressed(this.options.refresh());
            this.extra = made.extra;
            this.instructions = made.instructions;
        } catch (error) {
            if (!(error instanceof Interrupted)) console.warn('[BrickHands] Its tools could not be made again; the last ones stay');
        }
    }

    private async takeInbox(joining: boolean): Promise<number> {
        await this.remake();
        let taken = 0;
        while (this.inbox.length > 0) {
            const message = this.inbox.shift()!;
            this.readUpTo = Math.max(this.readUpTo, message.n);
            this.asked.push(message.text);
            this.texts.set(message.id, message.text);
            // Only a message that joins work already under way has to be placed; one that starts new work is that work
            if (joining) this.unmarked.add(message.id);
            await this.receive(message, joining);
            taken++;
        }
        if (this.news.length > 0) this.messages.push({ role: 'user', content: `(from the system, not the person) ${this.news.splice(0).join('\n')}` });
        return taken;
    }

    // ---- The model ----

    /**
     * Older bulky tool output, and older pages the Brick wrote, are set aside to a note; what the person said, files and sends are
     * never touched, and neither is what the last calls gave back.
     */
    private shorten(room = this.options.roomChars ?? 120_000): void {
        // The last few pictures stay in sight, so two can be compared; older ones leave a note that they were seen
        const pictures = this.messages.filter((m) => m.picture);
        for (const old of pictures.slice(0, -PICTURES_KEPT)) {
            old.content = `(you looked at ${old.picture} here; the picture itself is set aside)`;
            delete old.picture;
        }
        let latest = this.messages.length - 1;
        while (latest >= 0 && this.messages[latest].role !== 'assistant') latest--;
        let used = 0;
        let written = 0;
        for (let i = this.messages.length - 1; i >= 0; i--) {
            const message = this.messages[i];
            for (const call of [...(message.tool_calls ?? [])].reverse()) {
                if (call.function.name !== 'make_page' && call.function.name !== 'write_file') continue;
                if (call.function.arguments.length <= 2_000 || ++written <= 2 || used + call.function.arguments.length <= room) continue;
                const { path } = JSON.parse(call.function.arguments) as { path?: string };
                call.function.arguments = JSON.stringify({ path, content: `[set aside: the file is on your computer at ${path}; read_file shows it]` });
            }
            if (message.role !== 'tool' || typeof message.content !== 'string') continue;
            used += message.content.length;
            if (i < latest && used > room && message.content.length > 600)
                message.content = `${message.content.slice(0, 300)}\n[set aside: the whole result is record entry ${String(message.record)}; read_record with entry ${String(message.record)} gives it]`;
        }
    }

    /**
     * A request the model refused would be refused again with every later message, so what it may have choked on is taken out.
     * False when there is nothing left to take out.
     */
    private takeOutRefused(error: string): boolean {
        let changed = false;
        for (const message of this.messages) {
            if (!message.picture) continue;
            message.content = `(${message.picture}: the model did not accept this picture, so it is not shown)`;
            delete message.picture;
            changed = true;
        }
        if (changed && /(?:not|n't) support\w*[^.]{0,30}(?:image|vision)|(?:image|vision)[^.]{0,30}(?:not|n't) (?:supported|available)/i.test(error))
            this.blind = true;
        for (const message of this.messages.slice(this.accepted)) {
            if (message.role !== 'tool' || typeof message.content !== 'string' || message.content.length <= 600) continue;
            message.content = `[the model did not accept this result; it is record entry ${String(message.record)}]`;
            changed = true;
        }
        if (changed) return true;
        const size = () => JSON.stringify(this.messages).length;
        const before = size();
        this.shorten(0);
        return size() < before;
    }

    private async ask(purpose: string): Promise<Answer> {
        this.call = new AbortController();
        const nothing: Answer = { content: '', reasoning: '', calls: [], cut: true };
        if (this.inbox.length > 0 || (this.control !== 'go' && !this.held)) return nothing;
        this.shorten();
        const turns: Turn[] = this.messages.map(({ record: _record, picture: _picture, ...turn }) => turn);
        const length = this.messages.length;
        const { extra } = this;
        const system = [this.instructions, extra?.notes, HANDS_RULES].filter(Boolean).join('\n\n');
        // Its own tools come first: an App's tool of one of their names is not offered beside them
        const own = new Set<string>(HANDS_TOOLS.map((tool) => tool.function.name));
        const offered = extra ? [...HANDS_TOOLS, ...extra.tools.filter((tool) => !own.has(tool.function.name))] : HANDS_TOOLS;
        const started = Date.now();
        let content = '';
        let reasoning = '';
        let meta: AIStreamChunk['metadata'];
        let failed: string | undefined;
        let resting: string | undefined;
        const calls = new Map<string, { id: string; name: string; arguments: string }>();
        try {
            for await (const chunk of this.options.model.stream(system, turns, offered, this.call.signal, purpose)) {
                content += chunk.content ?? '';
                for (const piece of chunk.toolCalls ?? []) {
                    // A call that only began is not a call: its arguments are still being written
                    if (piece.began) continue;
                    const known = piece.id ? calls.get(piece.id) : Array.from(calls.values()).pop();
                    if (known) {
                        if (piece.arguments) known.arguments += piece.arguments;
                        if (piece.name) known.name = piece.name;
                    } else if (piece.id)
                        calls.set(piece.id, {
                            id: piece.id,
                            name: piece.name || '',
                            arguments: piece.arguments && piece.arguments !== '{}' ? piece.arguments : '',
                        });
                }
                if (chunk.done) {
                    meta = chunk.metadata;
                    reasoning = chunk.reasoning ?? '';
                }
            }
        } catch (error) {
            if (error instanceof ModelResting) resting = error.line;
            // No room for this call: the work pauses with its place kept, as at any pause
            else if (error instanceof ComputerCallsRefused) {
                this.refused('paused');
                return nothing;
            }
            else if (!this.call.signal.aborted) failed = error instanceof Error ? error.message : String(error);
        }
        const cut = this.call.signal.aborted;
        if (!cut && meta?.error) failed = meta.errorText ?? 'the model did not answer';
        if (!cut && !failed) this.accepted = length;
        this.options.record.add('model_call', {
            purpose,
            ms: Date.now() - started,
            cut,
            calls: [...calls.values()].map((c) => c.name),
            ...(meta?.tokensUsed ? { tokens: meta.tokensUsed } : {}),
            ...(failed ? { error: failed } : {}),
        });
        const status = meta?.errorStatus ?? (Number(/\b([45]\d\d)\b/.exec(failed ?? '')?.[1]) || undefined);
        const kind =
            meta?.tooLong || (status && [400, 413, 415, 422].includes(status))
                ? 'refused'
                : !status || status === 408 || status === 429 || status >= 500
                  ? 'down'
                  : 'no';
        return {
            content,
            reasoning,
            calls: [...calls.values()].filter((c) => c.name),
            cut,
            truncated: meta?.truncated === true,
            ...(failed ? { error: failed, failed: kind } : {}),
            ...(resting ? { resting } : {}),
        };
    }

    // ---- Facts and pages ----

    /** One measurement for one checksum. */
    private measure(path: string, sum: string): Promise<Measured> {
        const have = this.measured.get(sum);
        if (have) return have;
        const making = this.command(`node ${TOOLS_DIR}/measure-song.mjs ${quote(path)}`, 180).then((step) => {
            if (step.exitCode !== 0) throw new Error((step.stderr ?? '').split('\n').find((line) => line.startsWith('Error')) ?? 'it could not be measured');
            const found: Measured = { ...(JSON.parse(step.stdout ?? '') as Measured), sha256: sum, path };
            this.known.push(found);
            this.options.record.add('measured', { ...found });
            return found;
        });
        making.catch(() => this.measured.delete(sum));
        this.measured.set(sum, making);
        return making;
    }

    /** The song the person sent last, as it is on the computer. */
    private newestSong(): { path: string; sha256: string } | null {
        const row = [...this.options.record.entries]
            .reverse()
            .find((e) => e.kind === 'file' && String(e.from).startsWith('message ') && SOUND.test(String(e.path)));
        return row ? { path: String(row.path), sha256: String(row.sha256) } : null;
    }

    /**
     * What the words are held against: every song measured in this work, the one meant when none is named (the newest the person
     * sent or the Brick fetched itself), and what may be said besides: the person's own figures and those of files the Brick made.
     */
    private backing(): Backing | null {
        const sent = new Set<string>();
        const made = new Set<string>();
        const said: string[] = [];
        let newest: string | undefined;
        // What earlier jobs put on the computer and measured counts as well, and this job's comes after it
        for (const e of [...(this.options.earlier ?? []), ...this.options.record.entries]) {
            if (e.kind === 'message') said.push(String(e.text));
            if (e.kind === 'file' && e.from === 'written by the Brick') made.add(String(e.sha256));
            if (e.kind === 'file' && String(e.from).startsWith('message ') && SOUND.test(String(e.path))) {
                newest = String(e.sha256);
                sent.add(newest);
            } else if (e.kind === 'measured' && !sent.has(String(e.sha256))) newest = String(e.sha256);
        }
        if (newest === undefined && this.known.length === 0) return null;
        const allowed = givenBy(said);
        for (const song of this.known) {
            // What it rendered beside a song the person sent has no "file" entry of its own: any other measured file is one it made or fetched
            if (!made.has(song.sha256) && !(sent.size > 0 && !sent.has(song.sha256))) continue;
            allowed.tempos.push(...song.sections.flatMap((p) => (p.tempo.sure && p.tempo.bpm !== null ? [p.tempo.bpm] : [])));
            if (song.key.sure && song.key.key) allowed.keys.push(song.key.key);
        }
        return { newest: this.known.find((song) => song.sha256 === newest) ?? null, allowed };
    }

    private unbacked(text: string): string[] {
        const backing = this.backing();
        return backing ? unsupported(text, this.known, backing) : [];
    }

    /**
     * The words as they may go out. What nothing backs is held back for the model to put right, twice at most for one message;
     * after that the words go without those sentences, and say so.
     */
    private heldBack(text: string): { say: string; why: string[] } {
        const why = this.unbacked(text);
        if (why.length === 0) return { say: text, why };
        this.options.record.add('not_shown', { text, why });
        if (++this.holds <= MOST_HOLDS) return { say: '', why };
        const words = this.options.words ?? WORDS;
        return { say: `${backedOnly(text, this.known, this.backing()!)} ${words.notMeasured}`.trim(), why: [] };
    }

    /** Opens a page once as the person would and writes down what is wrong with it. */
    private async checkPage(path: string, files: string[], song: string | undefined): Promise<Page> {
        const page: Page = this.pages.get(path) ?? { path, checks: 0, problems: [], sums: '', files, sent: false };
        const source = (await this.get(path)).toString('utf8');
        const newest = this.newestSong();
        if (!song && newest && /<audio|new Audio|AudioContext|\.(mp3|wav|m4a|ogg)\b/i.test(source)) song = newest.path;
        page.song = song;
        // The song it plays goes with it
        page.files = [...new Set([...files, ...(song && source.includes(basename(song)) ? [song] : [])])].filter((f) => f !== path);
        const ask = Buffer.from(JSON.stringify({ page: path, files: page.files, ...(song ? { song } : {}) })).toString('base64');
        const opened = await this.command(`node ${TOOLS_DIR}/open-page.mjs ${ask}`, 90);
        if (opened.exitCode !== 0) throw new Error(`the check did not run: ${(opened.stderr ?? '').trim().slice(0, 300)}`);
        const seen = JSON.parse(opened.stdout ?? '') as {
            problems: string[];
            seen: Record<string, { text?: string }>;
            /** Left in files on the computer: a picture is far larger than what a command's printed words may be. */
            pictures: { of: string; file: string }[];
        };
        page.problems = [...seen.problems];
        if (song) {
            const sum = (await this.sums([song])).trim();
            const facts = await this.measure(song, sum).catch(() => null);
            const shown = Object.values(seen.seen)
                .map((s) => s.text ?? '')
                .join('\n');
            const allowed = this.backing()?.allowed;
            page.problems.push(...unsupported(`${source.replace(/data:[^"')]{500,}/g, '')}\n${shown}`, facts ? [facts] : [], { page: true, shown, allowed }));
        }
        page.sums = await this.sums([path, ...page.files]);
        page.checks++;
        page.sent = false;
        this.pages.set(path, page);
        // The last look on each screen is enough to judge it
        for (const kind of this.blind ? [] : ['desktop', 'phone']) {
            const picture = [...seen.pictures].reverse().find((p) => p.of.startsWith(kind));
            const taken = picture && (await this.get(picture.file).catch(() => null));
            if (picture && taken) this.shots.push({ of: `${basename(path)}, ${picture.of}`, url: `data:image/jpeg;base64,${taken.toString('base64')}` });
        }
        this.options.record.add('page_checked', { path, files: page.files, song: song ?? null, check: page.checks, problems: page.problems });
        return page;
    }

    private verdict(page: Page): string {
        const newest = this.newestSong();
        const older =
            page.song && newest && page.song !== newest.path ? `\nNote: it plays ${page.song}, and the newest song the person sent is ${newest.path}.` : '';
        const with_ = [page.path, ...page.files].join(', ');
        if (page.problems.length === 0)
            return `CHECK PASSED on desktop and phone${page.song ? `: it opens, and it plays ${page.song}` : ': it opens'}.${older}\nSend it now, with these files: ${with_}.${page.touched || this.blind ? '' : ' Only if the pictures below show something plainly broken, such as text that cannot be read, make one repair_page first. Taste is not a fault.'}`;
        const list = page.problems.map((p) => `- ${p}`).join('\n');
        if (page.checks >= MOST_CHECKS)
            return `CHECK ${page.checks} still found:\n${list}\nThat was the last repair. Send it with these files: ${with_}, and tell the person plainly what does not work.${older}`;
        return `CHECK FOUND FAULTS:\n${list}${older}\nRepair all of them in one repair_page. Leave the rest as it is.`;
    }

    /** The loop's own rule for building: build once, check once, repair what is broken, deliver. Null when the call may run. */
    private notNow(name: string, args: Record<string, unknown>): string | null {
        if (['send', 'mark_message', 'read_record'].includes(name) || (this.held && this.outside(name))) return null;
        // A page that works and was not sent yet goes to the person before anything else is done
        const ready = [...this.pages.values()].find((p) => !p.sent && p.problems.length === 0);
        if (ready) {
            if (name === 'repair_page' && args.path === ready.path && !ready.touched) {
                ready.touched = true;
                return null;
            }
            return `Not run: ${ready.path} passed its check and the person is waiting for it. Send it now, with ${[ready.path, ...ready.files].join(', ')}. Anything else comes after.`;
        }
        const spent = [...this.pages.values()].find((p) => !p.sent && p.checks >= MOST_CHECKS);
        if (spent && (name === 'repair_page' || name === 'make_page'))
            return `Not run: ${spent.path} was repaired as often as is useful. Send it and say plainly what does not work: ${spent.problems.join('; ')}`;
        return null;
    }

    // ---- The tools ----

    private async run(args: Record<string, unknown>): Promise<string> {
        const command = String(args.command ?? '');
        if (args.background) {
            const halts = this.halts;
            await this.ready();
            if (this.halts !== halts) return this.notRun();
            const step = this.nextStep('run');
            let answer: ComputerStep;
            try {
                answer = await this.door(step, { kind: 'run', command, background: true });
            } catch (error) {
                if (!(error instanceof Interrupted)) throw error;
                void this.end(step);
                return told(null, this.endedBy());
            }
            if (answer.state !== 'running' && answer.state !== 'unknown') return told(answer, null);
            const { id } = this.keep(step, false);
            return answer.state === 'unknown' ? `started as ${id}, though the answer was lost: check it before you count on it` : `started as ${id}`;
        }
        const { step, ended, job } = await this.finish({ kind: 'run', command, timeoutSeconds: Math.min(Number(args.timeout_seconds) || 120, 900) }, true);
        if (job)
            return `Still running as ${job}: a new message arrived, so the command goes on in the background. Answer the message now. You will be told when it ends, or look with check.`;
        return told(step, ended);
    }

    /** One look at a background command, waiting at most `seconds` for its end. */
    private async look(job: Job, seconds: number): Promise<void> {
        if (job.done) return;
        const step = await this.step({ kind: 'check', of: job.step, waitSeconds: seconds });
        if (step.state === 'running' || job.done) return;
        if (step.state === 'unknown' && ++job.unknowns < UNKNOWN_LOOKS) return this.rest(this.retryMs);
        this.settle(job, step);
    }

    /** Resolves true once the words are in the chat; false when the chat would not take them yet. */
    private async tell(text: string, files: HandsFile[]): Promise<boolean> {
        const id = `o${randomUUID().slice(0, 8)}`;
        this.options.record.add('sending', { id, ...written(text, files) });
        await this.options.record.flush?.();
        if (this.options.record.lost) {
            this.refused('superseded');
            return false;
        }
        return this.deliver({ id, text, files });
    }

    /** Words the chat refused go first, so nothing arrives out of order. */
    private async deliver(out: Outgoing): Promise<boolean> {
        if ((await this.sendUnsent()) && (await this.attempt(out))) return true;
        this.unsent.push(out);
        this.sendLater(0);
        return false;
    }

    private async attempt(out: Outgoing): Promise<boolean> {
        for (let attempt = 0; attempt < SEND_TRIES; attempt++) {
            try {
                await this.options.chat.say(out.text, out.files, out.id);
                this.went(out);
                return true;
            } catch (error) {
                this.options.record.add('not_delivered', { id: out.id, error: error instanceof Error ? error.message : String(error) });
                if (attempt + 1 < SEND_TRIES) await this.rest(this.retryMs * 2 ** attempt);
            }
        }
        return false;
    }

    private went(out: Outgoing): void {
        const waiting = this.unsent.indexOf(out);
        if (waiting >= 0) this.unsent.splice(waiting, 1);
        this.options.record.add('sent', { id: out.id, ...written(out.text, out.files) });
        // Words that went out: a wrong one said later is given its chance to be put right again
        this.holds = 0;
    }

    private async sendUnsent(): Promise<boolean> {
        while (this.unsent.length > 0) if (!(await this.attempt(this.unsent[0]))) return false;
        return true;
    }

    /** The chat was away: the words go when it is back, without anybody having to write first. */
    private sendLater(pause: number): void {
        if (pause >= LONG_PAUSES.length) return;
        setTimeout(() => {
            if (this.running || this.unsent.length === 0 || this.control === 'gone') return;
            const out = this.unsent[0];
            void Promise.resolve(this.options.chat.say(out.text, out.files, out.id)).then(
                () => {
                    this.went(out);
                    if (this.unsent.length > 0) this.sendLater(pause);
                    else this.atRest();
                },
                () => this.sendLater(pause + 1),
            );
        }, this.retryMs * LONG_PAUSES[pause]).unref?.();
    }

    /** The work is finished: a server or watcher left running is ended, so the computer can rest. */
    private endLeft(): void {
        for (const job of this.jobs.values()) {
            if (job.awaited) continue;
            job.told = true;
            if (job.done) continue;
            job.done = true;
            job.output = 'ENDED when the work was finished.';
            void this.end(job.step);
        }
    }

    private async send(args: Record<string, unknown>): Promise<string> {
        const halts = this.halts;
        let text = String(args.text ?? '');
        const paths = [...((args.files as string[] | undefined) ?? [])];
        if (this.held && paths.length > 0) return 'Not sent: the computer is not yours right now, so no file can be taken from it. Words can be sent.';
        // Nothing about a song goes out as a fact that no measurement backs
        const checked = this.heldBack(text);
        if (checked.why.length > 0) return `Not sent. ${checked.why.join(' ')} Correct it or say you are not sure, and send again.`;
        text = checked.say;
        // No page goes out that was not opened exactly as it is now
        for (const path of paths.filter((p) => /\.html?$/i.test(p))) {
            const known = this.pages.get(path);
            if (known) paths.push(...known.files.filter((f) => !paths.includes(f)));
            const same = known && (await this.sums([path, ...known.files]).catch(() => '')) === known.sums;
            const page = same
                ? known
                : await this.checkPage(
                      path,
                      paths.filter((p) => p !== path),
                      known?.song,
                  );
            if (page.problems.length > 0 && page.checks < MOST_CHECKS) return `Not sent. ${this.verdict(page)}`;
            paths.push(...page.files.filter((f) => !paths.includes(f)));
            if (!same) this.shots.length = 0;
        }
        const files: HandsFile[] = [];
        for (const path of paths) {
            let bytes: Buffer;
            try {
                bytes = await this.get(path);
            } catch (error) {
                return `Not sent: ${error instanceof Error ? error.message : String(error)}`;
            }
            files.push({ name: basename(path), bytes, sha256: sha256(bytes) });
        }
        // Opening and reading the files took a while: what the person did meanwhile comes first
        if (this.halts !== halts || (this.control !== 'go' && !this.held)) return 'Not sent: the person stopped, paused or took over.';
        if (this.inbox.length > 0) return 'Not sent: a new message arrived first. Read it, then decide again.';
        // What the chat's line may call done: the Brick's own word, with the send that ends its turn
        if (args.last === true && args.done === true) this.options.record.add('finished', {});
        if (!(await this.tell(text, files))) return 'The chat did not take it yet. It goes again by itself: do not send it a second time.';
        for (const path of paths) {
            const page = this.pages.get(path);
            if (page) Object.assign(page, { sent: true, checks: 0, touched: false });
        }
        if (args.last === true) this.endLeft();
        return args.last === true ? 'sent' : 'sent (if you have nothing new to add to this, end your turn without a word)';
    }

    private async writePage(args: Record<string, unknown>): Promise<string> {
        const path = String(args.path);
        const sum = await this.put(path, Buffer.from(String(args.content ?? '')));
        this.options.record.add('file', { path, sha256: sum, from: 'written by the Brick' });
        return this.verdict(await this.checkPage(path, (args.files as string[] | undefined) ?? [], args.song ? String(args.song) : undefined));
    }

    private async repairPage(args: Record<string, unknown>): Promise<string> {
        const path = String(args.path);
        let source = (await this.get(path)).toString('utf8');
        for (const [i, change] of ((args.changes as { old: string; new: string }[] | undefined) ?? []).entries()) {
            const times = change.old ? source.split(change.old).length - 1 : 0;
            if (times !== 1) return `Nothing was changed: the old text of change ${i + 1} is in the page ${times} times, and it must be there once.`;
            source = source.replace(change.old, () => change.new);
        }
        const sum = await this.put(path, Buffer.from(source));
        this.options.record.add('file', { path, sha256: sum, from: 'written by the Brick' });
        const before = this.pages.get(path);
        return this.verdict(
            await this.checkPage(path, (args.files as string[] | undefined) ?? before?.files ?? [], args.song ? String(args.song) : before?.song),
        );
    }

    private async tool(name: string, args: Record<string, unknown>): Promise<string> {
        const { record } = this.options;
        switch (name) {
            case 'run':
                return this.run(args);
            case 'check': {
                const job = this.jobs.get(String(args.job));
                if (!job) return 'no such command (it may not have survived a restart)';
                await this.look(job, 0);
                job.told = job.done;
                return job.done ? job.output : 'still running';
            }
            case 'read_file': {
                const path = String(args.path);
                // A picture is looked at, not read as text
                if (/\.(png|jpe?g|webp|gif)$/i.test(path)) return this.showPicture(path);
                return told(await this.command(`tail -c +${Math.max(0, Number(args.offset) || 0) + 1} -- ${quote(path)} | head -c 20000`), null);
            }
            case 'measure_song': {
                if (!this.options.scripts) return 'songs cannot be measured here';
                const path = String(args.path);
                return describe(await this.unlessMessaged(this.measure(path, (await this.sums([path])).trim())));
            }
            case 'make_page':
                return this.writePage(args);
            case 'repair_page':
                return this.repairPage(args);
            case 'write_file': {
                // A page is always written and checked in one step, whichever way it was written
                if (/\.html?$/i.test(String(args.path)) && this.options.scripts) return this.writePage(args);
                const bytes = Buffer.from(String(args.content ?? ''));
                const sum = await this.put(String(args.path), bytes);
                record.add('file', { path: String(args.path), sha256: sum, from: 'written by the Brick' });
                return `written, ${bytes.length} bytes, sha256 ${sum}`;
            }
            case 'browser': {
                if (args.action === 'look' && this.blind) return 'Your model cannot see pictures: use the text action instead.';
                // A mark for a held click is only ever the one the person's yes came with, never one the model wrote
                const { approved: _written, ...wanted } = args;
                if (args.action === 'click') {
                    if (!CLICK_DOES.some((does) => does === args.does)) return `Not clicked: say what this click does (does: ${CLICK_DOES.join(', ')}).`;
                    if ((this.changed.get(String(args.selector)) ?? 0) >= MOST_CHANGES)
                        return 'Not clicked: that page keeps changing under the question. Ask them to take over and press it.';
                }
                let { step, ended } = await this.finish({ kind: 'browser', ...(wanted as { action: 'text' }) });
                if (args.action === 'click' && step?.exitCode === HELD_CLICK_EXIT) {
                    const held = heldClick(step.stdout);
                    if (!held) return 'Not clicked.';
                    const yes = await this.approval(held);
                    if (yes === 'unanswered') return 'Not clicked: nobody answered. Say what is waiting for them; do not ask again until they write.';
                    if (yes !== true)
                        return yes === false
                            ? 'Not clicked: the person said no.'
                            : this.options.chat.approve && yes !== 'no_card'
                              ? 'Not clicked: something new came in before they answered. Read it first, and click again if it still holds.'
                              : `Not clicked: “${held.what}” pays or sends something, so only the person does that. Tell them what it is and ask them to take over and press it.`;
                    ({ step, ended } = await this.finish({
                        kind: 'browser',
                        action: 'click',
                        selector: String(args.selector),
                        does: args.does as ClickDoes,
                        approved: held.mark,
                    }));
                    if (step?.exitCode === HELD_CLICK_EXIT) {
                        this.changed.set(String(args.selector), (this.changed.get(String(args.selector)) ?? 0) + 1);
                        return 'Not clicked: the page changed after they said yes, so it has to be asked again.';
                    }
                }
                if (args.action === 'look' && !ended && step?.state === 'done' && step.exitCode === 0) {
                    this.shots.push({
                        of: args.phone ? 'the browser, phone size' : 'the browser',
                        url: `data:image/jpeg;base64,${(step.stdout ?? '').trim()}`,
                    });
                    return 'The screen is shown to you below.';
                }
                return told(step, ended);
            }
            case 'send':
                return this.send(args);
            case 'ask_for_person':
                return this.askForPerson(args);
            case 'read_record':
                return this.readRecord(args);
            case 'mark_message':
                if (!this.unmarked.delete(String(args.id))) return 'no unmarked message with that id';
                record.add('mark', { id: String(args.id), mark: String(args.mark) });
                if (args.mark === 'kept for afterwards') this.kept.push(this.texts.get(String(args.id)) ?? String(args.id));
                return 'marked';
            default:
                return this.outside(name) ? this.app(name, args) : 'no such tool';
        }
    }

    /** An App's tool, the memory or another of the Brick's own that does not touch the computer. */
    private outside(name: string): boolean {
        return !HANDS_TOOLS.some((tool) => tool.function.name === name) && !!this.extra?.tools.some((tool) => tool.function.name === name);
    }

    /**
     * A call outside the computer may send something, so it is treated like a step: written down and kept before it goes out, then how
     * it ended. One with no end written may have gone through. What it answered is not kept.
     */
    private async app(name: string, args: Record<string, unknown>): Promise<string> {
        const { record } = this.options;
        const stops = this.stops;
        const id = `a${randomUUID().slice(0, 8)}`;
        const started = record.add('app_started', { id, tool: name });
        await record.flush?.();
        if (record.lost) this.refused('superseded');
        const stopped = this.stops !== stops || (this.control as string) === 'gone';
        if (stopped || record.unwritten?.(started)) {
            record.add('app_done', { id, how: 'not_sent' });
            return stopped ? this.notRun() : 'Not run: it could not be written down just now, so nothing was sent. Try again in a moment.';
        }
        const cut = new AbortController();
        this.apps.add(cut);
        // Raced, so Stop is at once although the App does not listen
        const pressed = new Promise<never>((_resolve, reject) => cut.signal.addEventListener('abort', () => reject(new Interrupted()), { once: true }));
        try {
            const answered = await Promise.race([this.extra!.run(name, args, cut.signal), pressed]);
            const { text, how, say } = typeof answered === 'string' ? { text: answered, how: 'done' as const, say: undefined } : answered;
            record.add('app_done', { id, how });
            if (say && this.stops === stops) this.answerWords = say;
            return how === 'unknown' ? `${text}\n${MAY_HAVE}` : text;
        } catch (error) {
            // Closed: the end stays unwritten, which reads as unknown to whoever takes the job up
            if ((this.control as string) !== 'gone') record.add('app_done', { id, how: 'unknown' });
            const why =
                error instanceof Interrupted || cut.signal.aborted
                    ? 'STOPPED by the person before it answered.'
                    : `failed: ${error instanceof Error ? error.message : String(error)}.`;
            return `${why} ${MAY_HAVE}`;
        } finally {
            this.apps.delete(cut);
        }
    }

    private cutApps(): void {
        this.stops++;
        for (const app of this.apps) app.abort();
    }

    /** A picture goes into the talk only when a model will take it: one it refuses would spoil every later message. */
    private async showPicture(path: string): Promise<string> {
        if (this.blind) return 'Your model cannot see pictures, so this was not shown. Judge the file another way, or tell the person you could not look.';
        let bytes: Buffer;
        try {
            bytes = await this.get(path, PICTURE_MOST);
        } catch (error) {
            if (!(error instanceof TooLarge)) throw error;
            return `Not shown: it is ${(error.bytes / 1024 / 1024).toFixed(1)} MB, too large to look at. Make a smaller copy on your computer (under 1.5 MB) and look at that.`;
        }
        const kind = sniffType(bytes);
        const size = kind && headerSize(bytes, kind);
        if (!kind || !size) return 'Not shown: this file is not a picture that can be looked at (png, jpeg, gif or webp).';
        if (size.width > PICTURE_SIDE_MOST || size.height > PICTURE_SIDE_MOST)
            return `Not shown: it is ${size.width} x ${size.height} pixels, too large to look at. Make a smaller copy on your computer and look at that.`;
        this.shots.push({ of: path, url: `data:image/${kind};base64,${bytes.toString('base64')}` });
        return 'The picture is shown to you below.';
    }

    /** The person's yes or no to a held click; null when there is nobody to ask, or something else came first. */
    private async approval({ mark: _mark, ...ask }: HeldClick & { mark: string }): Promise<boolean | 'unanswered' | 'no_card' | null> {
        const { chat, record } = this.options;
        if (!chat.approve || this.inbox.length > 0) return null;
        const over = new AbortController();
        const message = new Promise<null>((resolve) => {
            const look = () => {
                if (over.signal.aborted) return;
                if (this.inbox.length > 0) resolve(null);
                else this.wakers.push(look);
            };
            look();
        });
        const halts = this.halts;
        record.add('ask', { ...ask });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<'unanswered'>(
            (resolve) => (timer = setTimeout(() => resolve('unanswered'), this.options.answerWithin?.() ?? ANSWER_WITHIN_MS)),
        );
        try {
            const answer = chat.approve(ask, over.signal).then((said) => said ?? ('no_card' as const));
            const yes = await this.unlessPressed(Promise.race([answer, message, late]));
            const stands = this.halts === halts && this.inbox.length === 0 ? yes : null;
            record.add('answer', { yes: stands === 'no_card' ? null : stands });
            return stands;
        } catch (error) {
            if (!(error instanceof Interrupted)) throw error;
            return null;
        } finally {
            clearTimeout(timer);
            // The question is over: whoever shows it closes it, and a late yes goes nowhere
            over.abort();
        }
    }

    /** One entry whole (in pieces, when it is long), or the entries that hold some words. */
    private readRecord(args: Record<string, unknown>): string {
        const { entries } = this.options.record;
        const asked = String(args.words ?? '').trim();
        const number = Number(args.entry ?? (/^\d+$/.test(asked) ? asked : 0));
        const entry = number ? entries.find((e) => e.n === number) : undefined;
        if (entry) {
            const whole = entry.kind === 'result' ? String(entry.result) : JSON.stringify(entry);
            const from = Math.max(0, Number(args.offset) || 0);
            const piece = whole.slice(from, from + ENTRY_PIECE);
            const left = whole.length - from - piece.length;
            return left > 0 ? `${piece}\n[${left} characters more: read_record with entry ${number} and offset ${from + piece.length}]` : piece;
        }
        const words = asked.toLowerCase().split(/\s+/).filter(Boolean);
        const found = entries.filter((e) => e.kind !== 'model_call' && e.kind !== 'step' && words.every((w) => JSON.stringify(e).toLowerCase().includes(w)));
        return (
            found
                .slice(-40)
                .map((e) => JSON.stringify(e).slice(0, 700))
                .join('\n') || 'nothing in the record'
        );
    }

    // ---- The loop ----

    /** Every message read so far is being answered by the model: each is one reply. One it could never be reached for is none. */
    private countReplies(): void {
        const entries = this.options.record.entries;
        const rested = entries.map((e) => e.kind).lastIndexOf('rest');
        const from = rested < 0 ? 0 : Number(entries[rested].upTo ?? 0);
        for (const e of entries) {
            if (e.kind !== 'message' || typeof e.ref !== 'string' || e.n <= from || e.n > this.readUpTo || this.counted.has(e.ref)) continue;
            this.counted.add(e.ref);
            this.options.chat.answered?.(e.ref);
        }
    }

    private async work(): Promise<void> {
        const { record } = this.options;
        const words = this.options.words ?? WORDS;
        let purpose = 'start';
        // A message that starts work, or follows a Stop, is that work; later ones join it
        let joining = false;
        let reminded = 0;
        let placing = false;
        let spoke = false;
        let silent = 0;
        let lengthCuts = 0;
        let justSent = false;
        // While the person holds the computer: a message still waits for its answer
        let owed = false;
        let heldTries = 0;
        let spokeHeld = false;
        let refusals = 0;
        let downs = 0;
        let pauses = 0;
        let toldDown = false;
        const carriedOver = this.unfinished && (this.control as string) !== 'stopped';
        this.unfinished = false;
        if (carriedOver) {
            this.messages.push({
                role: 'user',
                content: `(from the system, not the person) You could not be reached for a while, so this is not finished: ${this.asked.map((a) => `“${a}”`).join(' and ')}. Carry on with it, and deal with anything new.`,
            });
        }
        // How often the very same look was taken in the last minute, with nothing done in between that could change it
        const looked = new Map<string, { times: number; since: number }>();
        // When the person last got something, or the model was last reminded that they wait
        let given = Date.now();
        for (let turn = 1; turn <= (this.options.maxSteps ?? 200); turn++) {
            // Nothing runs until Hand back. A message is still answered
            while (this.held && this.inbox.length === 0 && !owed) await this.woken();
            if (this.control === 'gone') return;
            if (record.full) {
                // This job is over: what comes next is a new job, with a new record
                await this.tell(words.recordFull, []);
                this.ranOut = true;
                this.control = 'gone';
                for (const job of this.jobs.values()) if (!job.done) void this.end(job.step);
                return;
            }
            if (this.unsent.length > 0) await this.sendUnsent();
            // Said also when the hand back came before the loop got here
            if (this.interrupted && (this.control as string) === 'go') {
                const { how, from, why } = this.interrupted;
                this.interrupted = null;
                owed = false;
                if (this.asked.length > 0) {
                    this.messages.push({
                        role: 'user',
                        content: `(from the system, not the person) ${why ? `${why} That has passed.` : how === 'paused' ? `The person paused you from ${from} to ${new Date().toISOString()} and has now let you go on.` : `The person had the screen from ${from} to ${new Date().toISOString()} and has now handed the computer back to you. You have control again; the screen may look different.`} Nothing was cancelled. What they asked is not finished yet: ${this.asked.map((a) => `“${a}”`).join(' and ')}. Carry on with it now, from where you were, and do an interrupted step again. Do not ask whether to go on.${spokeHeld ? ' What you already answered meanwhile needs nothing more.' : ''}`,
                    });
                    given = Date.now();
                }
                spokeHeld = false;
            }
            if (this.control === 'stopped') {
                this.unfinished = false;
                const why = this.why;
                this.why = undefined;
                record.add('stopped', {});
                if (!why) await this.tell(words.stopped, []);
                else if (why.said) await this.tell(why.said, []);
                this.control = 'go';
                owed = false;
                // What was sent before Stop belongs to the stopped work; what came after it is new
                for (const message of this.inbox.splice(0, this.inbox.filter((m) => m.at <= this.stoppedAt).length)) {
                    this.readUpTo = Math.max(this.readUpTo, message.n);
                    this.asked.push(message.text);
                    await this.receive(message);
                }
                this.messages.push({
                    role: 'user',
                    content: `(from the system, not the person) ${why ? `${why.told}${why.said ? ` The person was told: “${why.said}”` : ''}` : `The person pressed Stop at ${new Date(this.stoppedAt).toISOString()}, and was told: “${words.stopped}” It was their choice, not a fault or a time limit.`} This work is over: ${this.asked.map((a) => `“${a}”`).join(' and ')}. Its commands were ended. Do not start it again, repeat it or finish it, unless a later message asks for it. Go only by what they write next.`,
                });
                this.asked = [];
                this.unmarked.clear();
                this.kept.length = 0;
                this.jobs.forEach((job) => (job.told = true));
                this.pages.forEach((page) => (page.sent = true));
                if (this.inbox.length === 0) return;
                joining = false;
            }
            const arrived = await this.takeInbox(joining);
            if (arrived > 0) this.changed.clear();
            if (arrived > 0) {
                downs = 0;
                pauses = 0;
                this.holds = 0;
            }
            if (arrived > 0 && joining) {
                purpose = 'after a new message';
                // What was made so far may no longer be what they want: nothing has to go out first, and repairs count anew
                this.pages.forEach((page) => Object.assign(page, { sent: true, checks: 0, touched: false }));
                spoke = false;
                silent = 0;
                given = Date.now();
            }
            joining = true;
            if (arrived > 0 && this.held) {
                owed = true;
                heldTries = 0;
                this.messages.push({
                    role: 'user',
                    content: `(from the system, not the person) ${this.why ? this.why.told : `The person ${this.control === 'paused' ? 'has paused the work' : 'has the screen'},`} so nothing can run on your computer now. Answer their message in words. The work goes on when they ${this.control === 'paused' ? 'let you continue' : 'hand back'}.`,
                });
            }
            if ((this.control as string) !== 'go' && !(this.held && owed)) continue;
            const halts = this.halts;
            const stops = this.stops;
            const askedHeld = this.held;
            this.doing = purpose.replace(/ /g, '_');
            const answer = await this.ask(purpose);
            if (answer.cut) continue;
            if (answer.resting) {
                await this.tell(answer.resting, []);
                this.unfinished = true;
                return;
            }
            if (answer.error) {
                record.add('failed', { error: answer.error });
                // Down on our side and nothing of theirs running: none of this time is use of their computer
                if (answer.failed === 'down' && !this.commandRunning) this.options.chat.still?.();
                if (answer.failed === 'refused' && refusals < 2 && this.takeOutRefused(answer.error)) {
                    refusals++;
                    continue;
                }
                if (answer.failed === 'down' && downs < MODEL_TRIES) {
                    downs++;
                    await Promise.race([this.rest(this.retryMs * 2 ** downs), this.woken()]);
                    continue;
                }
                if (!toldDown) await this.tell(words.modelFailed, []);
                toldDown = true;
                if (answer.failed === 'down' && pauses < LONG_PAUSES.length) {
                    await Promise.race([this.rest(this.retryMs * LONG_PAUSES[pauses++]), this.woken()]);
                    continue;
                }
                // What is unfinished stays where it was: a Hand back or the next message finds it
                if (this.held) {
                    owed = false;
                    continue;
                }
                this.unfinished = true;
                return;
            }
            purpose = 'continue';
            this.countReplies();
            refusals = 0;
            downs = 0;
            pauses = 0;
            toldDown = false;
            // Thinking that hit the length limit is not the end of the work: it is left out, the model is told, and the work goes on
            if (answer.truncated && !answer.content.trim() && answer.calls.length === 0 && ++lengthCuts <= 3) {
                this.messages.push({
                    role: 'user',
                    content:
                        '(from the system, not the person) Your last answer was too long and was cut off, so nothing of it was done. Go on in small steps: think briefly, then act.',
                });
                continue;
            }
            this.messages.push({
                role: 'assistant',
                content: answer.content || null,
                ...(answer.reasoning ? { reasoning_content: answer.reasoning } : {}),
                ...(answer.calls.length
                    ? {
                          tool_calls: answer.calls.map((c) => ({
                              id: c.id,
                              type: 'function' as const,
                              function: { name: c.name, arguments: parses(c.arguments) ? c.arguments || '{}' : '{}' },
                          })),
                      }
                    : {}),
            });
            // Words written while only putting a message in its place are for the record, not for the person
            if (answer.calls.some((c) => c.name !== 'mark_message' || c.arguments.includes('kept for afterwards'))) placing = false;
            // So are words that only follow a send while there is nothing to do but wait for a file
            const echo = justSent && answer.calls.length === 0 && this.copies.size > 0;
            if (echo) record.add('not_shown', { text: answer.content });
            const { say, why: unbacked } = answer.content.trim() && !placing && !echo ? this.heldBack(answer.content) : { say: '', why: [] };
            let answered = false;
            if (say.trim()) {
                spoke = true;
                answered = true;
                await this.tell(say, []);
            }
            let last = false;
            justSent = answer.calls.some((c) => c.name === 'send') && answer.calls.every((c) => c.name === 'send' || c.name === 'mark_message');
            for (const call of answer.calls) {
                // Before every tool call: newer input, Stop, Pause and Take over come first. The loop does this, not the model
                let result: string;
                // While the person holds the computer, only what does not touch it
                const outside = this.outside(call.name);
                const wordsOnly =
                    this.held &&
                    (outside ||
                        call.name === 'mark_message' ||
                        call.name === 'read_record' ||
                        (call.name === 'send' && parses(call.arguments) && !(JSON.parse(call.arguments || '{}') as { files?: string[] }).files?.length));
                // Taking the screen or pausing holds the computer, not an App or the memory: only Stop ends those
                const blocked = outside
                    ? this.stops !== stops || (this.control as string) === 'stopped' || (this.control as string) === 'gone'
                    : this.halts !== halts || ((this.control as string) !== 'go' && !wordsOnly);
                if (blocked) result = this.notRun();
                else if (this.inbox.length > 0 && call.name !== 'mark_message') result = 'Not run: a new message arrived first. Read it, then decide again.';
                else if (!parses(call.arguments)) result = 'Not run: the call was cut off and its input could not be read.';
                else {
                    const parsed = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
                    // What a computer step is for is words for the card, not part of what is done: a repeat is a repeat whatever it is called
                    const { doing, ...rest } = parsed;
                    const args = COMPUTER_TOOLS.has(call.name) ? rest : parsed;
                    const input = JSON.stringify(args);
                    const exact = call.name + JSON.stringify(call.name === 'run' ? args.command : args);
                    const held = this.stopped.delete(exact)
                        ? 'Not run: this is exactly what the person stopped. Only if a message from them after the Stop asks for it, call it again.'
                        : this.notNow(call.name, args);
                    this.current = { call: exact };
                    if (CHANGES.has(call.name)) looked.clear();
                    const same = looked.get(call.name + input);
                    const now = same && Date.now() - same.since < 60_000 ? same : { times: 0, since: Date.now() };
                    const times = ++now.times;
                    looked.set(call.name + input, now);
                    record.add('step_started', { call: call.id, tool: call.name });
                    const card = COMPUTER_TOOLS.has(call.name) ? cardWords(call.name, doing) : '';
                    if (!held && times <= 3 && card) this.options.chat.doing?.(card);
                    try {
                        result = held
                            ? held
                            : times > 3
                              ? 'Not run: you already did exactly this three times and nothing you did has changed it since. Use what you saw, and finish or do something else.'
                              : await this.tooling.run({ left: false }, () => this.tool(call.name, args));
                    } catch (error) {
                        result =
                            error instanceof Interrupted
                                ? told(null, this.endedBy())
                                : error instanceof StepRefused
                                  ? error.reason === 'control_changed'
                                      ? 'Not run: the computer changed hands since you last looked. Look at it again, then decide.'
                                      : error.reason === 'person_has_it'
                                        ? 'Not run: the person took over the screen.'
                                        : error.reason === 'paused'
                                          ? 'Not run: the person paused the work.'
                                          : error.why
                                            ? `${error.reason === 'starting' ? 'Not done yet' : 'Not run'}: ${error.why}.`
                                            : error.reason === 'starting'
                                              ? 'Not done yet: your computer is still starting. It has not failed. Answer what was asked, then do this again.'
                                              : `Not run: the computer did not take it (${error.reason}).`
                                  : `failed: ${error instanceof Error ? error.message : String(error)}`;
                    }
                    this.current = null;
                }
                if (call.name === 'send') {
                    spoke = true;
                    given = Date.now();
                    if (result.startsWith('sent')) answered = true;
                    last = result.startsWith('sent') && parses(call.arguments) && (JSON.parse(call.arguments) as { last?: boolean }).last === true;
                } else if (call.name === 'ask_for_person' && result.startsWith('asked')) {
                    spoke = answered = last = true;
                    given = Date.now();
                } else {
                    if (!this.held && !spoke && ++silent === 2)
                        result +=
                            '\n(from the system: you have said nothing yet about this. If there is more to do, send one short line about what you are doing.)';
                    if (!this.held && Date.now() - given > STUDY_MS) {
                        given = Date.now();
                        result +=
                            '\n(from the system: the person has been waiting a while. If something is to be made, stop studying: make the whole first version now from what you know, open it once, and send it. If you are only waiting for time to pass, carry on.)';
                    }
                }
                const n = record.add('result', { call: call.id, tool: call.name, result: clip(result) });
                this.messages.push({ role: 'tool', tool_call_id: call.id, content: result, record: n });
                if (this.answerWords) {
                    const checked = this.heldBack(this.answerWords);
                    this.answerWords = null;
                    unbacked.push(...checked.why);
                    if (checked.say) {
                        await this.tell(checked.say, []);
                        spoke = answered = last = true;
                    }
                }
            }
            for (const { of, url } of this.shots.splice(0))
                this.messages.push({
                    role: 'user',
                    picture: of,
                    content: [
                        { type: 'text', text: `(${of}, as you asked to see it; not a message from the person)` },
                        { type: 'image_url', image_url: { url } },
                    ],
                });
            if (this.held) {
                spokeHeld ||= answered;
                // Only an answer given while held can still be owed: a list the press cut short is not one
                owed = askedHeld && (unbacked.length > 0 || (!answered && answer.calls.length > 0)) && ++heldTries < 3;
            }
            if (unbacked.length > 0) {
                this.messages.push({
                    role: 'user',
                    content: `(from the system, not the person) Your words were not shown to the person. ${unbacked.join(' ')} Correct it or say you are not sure.`,
                });
                if (!last) continue;
            }
            // Answered while held, or handed back meanwhile: what is unfinished is still to do
            if (this.held || this.interrupted) continue;
            if ((answer.calls.length === 0 || last) && this.inbox.length === 0) {
                // A command left running in the background, or a copy on its way, is waited for: no model call is spent on waiting
                const left = [...this.jobs].filter(([, job]) => !job.told);
                if (left.length > 0 && this.copies.size === 0 && this.news.length === 0) {
                    while (left.every(([, job]) => !job.done) && this.news.length === 0 && this.inbox.length === 0 && (this.control as string) === 'go') {
                        // A computer that does not answer is not asked again at once
                        const looks = left.map(([, job]) => this.look(job, LOOK_SECONDS).catch(() => this.rest(2000)));
                        await Promise.race([Promise.race(looks), this.woken()]);
                    }
                    // What it printed is material, so it is not put into the talk as if somebody said it: the Brick reads it with check
                    for (const [id, job] of left.filter(([, job]) => job.done && !job.told)) {
                        job.told = true;
                        this.news.push(
                            `The background command ${id} has ended (exit ${job.exit ?? 'unknown'}). Read what it printed with check. (If that changes nothing for the person, end your turn without a word.)`,
                        );
                    }
                    continue;
                }
                if (this.copies.size > 0 || this.news.length > 0) {
                    while (this.copies.size > 0 && this.news.length === 0 && this.inbox.length === 0 && (this.control as string) === 'go')
                        await Promise.race([Promise.race(this.copies), this.woken()]);
                    given = Date.now();
                    continue;
                }
                if (this.unmarked.size > 0 && reminded < 2) {
                    reminded++;
                    placing = true;
                    this.messages.push({
                        role: 'user',
                        content: `(from the system, not the person) Mark these messages before you finish: ${[...this.unmarked].join(', ')}`,
                    });
                    continue;
                }
                if (this.kept.length > 0) {
                    this.messages.push({
                        role: 'user',
                        content: `(from the system, not the person) Before you finish: you kept these for afterwards: ${this.kept
                            .splice(0)
                            .map((a) => `“${a}”`)
                            .join(' and ')}. Take them up now.`,
                    });
                    continue;
                }
                return;
            }
        }
        record.add('step_limit', {});
        await this.tell(words.stepLimit, []);
    }
}
