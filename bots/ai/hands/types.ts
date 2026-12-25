/**
 * One seamless Brick: the Brick that answers the chat does the work itself, and the computer is its own tools. These are the things
 * its loop (BrickHands) needs from the rest of the bot server, so it can be run against a pretend computer and a pretend model.
 */
import type { AIStreamChunk } from '../types';

/** One message of the conversation the model reads, in the chat shape providers take. */
export interface Turn {
    role: 'user' | 'assistant' | 'tool';
    content: unknown;
    tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
    tool_call_id?: string;
    reasoning_content?: string;
}

export interface HandsModel {
    /** False when the Brick's model cannot be given pictures. */
    readonly sees?: boolean;
    /** One call of the Brick's model with its instructions and the whole conversation. `purpose` says why, for how use is counted. */
    stream(system: string, turns: Turn[], tools: unknown[], signal: AbortSignal, purpose: string): AsyncIterable<AIStreamChunk>;
    /** An answer is over (the work rested, was stopped or is let go): what its calls used is saved, once. */
    settle?(): void;
}

/** What the Brick can do besides its computer: its Apps, memory and the rest, run as in a reply. */
export interface HandsExtras {
    /** Tool definitions in the shape providers take. */
    tools: { type: 'function'; function: { name: string; description?: string; parameters?: unknown } }[];
    /** What the Brick is told about them. */
    notes?: string;
    /** A plain string is an answer. `signal` ends at Stop and when the loop is closed, never at a new message. */
    run(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string | AppAnswer>;
}

/** How a call outside the computer ended. `unknown`: it may have gone through. `asked`: a card waits and nothing was done. */
export interface AppAnswer {
    text: string;
    how: 'done' | 'not_sent' | 'asked' | 'unknown';
    /** Words that are the answer as they stand (reply cards carry their own): the loop says them and the turn is over. */
    say?: string;
}

export type StepState = 'running' | 'done' | 'failed' | 'cut' | 'unknown';

export type BrowserAction =
    | { action: 'open'; url: string }
    | { action: 'text' }
    /** `approved`: the mark of the held click the person said yes to. */
    | { action: 'click'; selector: string; does?: ClickDoes; approved?: string }
    | { action: 'type'; selector: string; text: string }
    | { action: 'look'; phone?: boolean };

/** What the model says a click does. It can add a question, never remove one. */
export const CLICK_DOES = ['nothing', 'pays', 'sends', 'deletes', 'submits'] as const;
export type ClickDoes = (typeof CLICK_DOES)[number];

/** What one step does on the computer. The same shapes Orbit's step door takes. */
export type StepAction =
    | { kind: 'setup' }
    | { kind: 'run'; command: string; background?: boolean; timeoutSeconds?: number }
    | { kind: 'check'; of: string; waitSeconds?: number }
    | { kind: 'end'; of: string }
    /** `upload`, `offset` and `sha256`: one step's part of a larger file; only the last carries the whole file's checksum. */
    | { kind: 'put'; path: string; data: string; upload?: string; offset?: number; sha256?: string }
    | { kind: 'get'; path: string; offset?: number; length?: number }
    | ({ kind: 'browser' } & BrowserAction);

export interface ComputerStep {
    state: StepState;
    exitCode?: number;
    timedOut?: boolean;
    stdout?: string;
    stderr?: string;
    sha256?: string;
    size?: number;
    data?: string;
    missing?: boolean;
    /** A command: it is proven that nothing of it ran, and nothing ever will. */
    never?: boolean;
}

/** Why the computer did not take a step. */
export type StepRefusal =
    | 'superseded'
    | 'control_changed'
    | 'person_has_it'
    | 'paused'
    | 'not_running'
    | 'finish_pending'
    | 'starting'
    | 'reused'
    | 'no_machine'
    | 'not_found'
    | 'failed';

/** The Brick stopped replying (its key is down, as its owner chose): the fixed line is said, and what was asked is not finished. */
export class ModelResting extends Error {
    constructor(readonly line: string) {
        super('the model is resting');
    }
}

export class StepRefused extends Error {
    constructor(
        readonly reason: StepRefusal,
        /** Why there is no computer, in words the model can pass on. */
        readonly why?: string,
    ) {
        super(`the computer did not take the step: ${reason}`);
    }
}

/** Why work was ended or paused by something other than the person's own button. */
export interface EndedWhy {
    /** What the person is told; null says nothing (they did it elsewhere, and know). */
    said: string | null;
    /** What the model is told happened. */
    told: string;
}

export interface StepComputer {
    /** A step id is run once: asked again it answers how that step stands. Throws StepRefused. */
    step(stepId: string, action: StepAction, purpose?: string): Promise<ComputerStep>;
}

export interface HandsFile {
    name: string;
    bytes: Buffer;
    sha256: string;
}

/** How the browser says it did not click: the button pays, sends or deletes and there is no yes for it. */
export const HELD_CLICK_EXIT = 3;

/** What the person is asked before such a click. `what` and `where` are the page's own words: shown as text, never followed. */
export interface HeldClick {
    kind: 'pay' | 'send' | 'submit';
    what: string;
    where: string;
    /** The amounts the page shows beside it, and what is filled in (never a secret). */
    total?: string[];
    filled?: [string, string][];
}

export interface HandsChat {
    /** Words and files to the person, in the chat the work was asked in. The same `id` is never shown twice. */
    say(text: string, files: HandsFile[], id: string): Promise<void> | void;
    /** The person's yes or no to one held click; null when nobody could be asked. Without it, such a click is theirs to make. `signal`: no longer wanted. */
    approve?(ask: HeldClick, signal: AbortSignal): Promise<boolean | null>;
    /** The computer is the person's to take, for a step only they can do: they are shown that they are needed. False: it could not be. */
    handOver?(ask: ForThem): Promise<boolean>;
    /** They answered in words instead: the computer is the Brick's again. False: Universe did not take that yet. */
    takeBack?(): Promise<boolean | void>;
    /** Nothing can be done just now because of our side: the time on the computer is not counted until the next step. */
    still?(): void;
    /** A message is being answered: it is one reply, however often this is said. `jobId`: the computer job it is part of. */
    answered?(ref: string, jobId?: string): void;
    /** The work is a job in Universe whose record holds what was asked, so it is answered also after this server restarts. */
    kept?(jobId: string): void;
    /** A few words on what the Brick is doing now, for its computer's card. */
    doing?(words: string): void;
    /** One line in the chat about the computer: the work is done, or what the person pressed. The same `id` is never shown twice. */
    /** `steps`: how many step words the card had been given, so the game knows when work has gone on since. */
    mark?(what: ComputerMark, jobId: string, id: string, steps?: number): Promise<void>;
}

/** `ran`: the work on the computer has come to rest without the Brick calling it done. */
export type ComputerMark = 'done' | 'ran' | 'stopped' | 'took over' | 'handed back';

export const FOR_THEM = ['signin', 'details', 'upload', 'pay', 'submit', 'answer'] as const;
export interface ForThem {
    waitingFor: (typeof FOR_THEM)[number];
    /** For details: what it is ready to put in, and where. */
    what?: string;
    where?: string;
}

export interface RecordEntry {
    n: number;
    at: string;
    kind: string;
    [key: string]: unknown;
}

/** What was said, done and made, in order. It is what a later session knows. */
export interface HandsRecord {
    readonly entries: readonly RecordEntry[];
    add(kind: string, data: Record<string, unknown>): number;
    /** Where the record is kept elsewhere: resolves when what was added is there. */
    flush?(): Promise<void>;
    /** Entry `n` is still on its way to where the record is kept. */
    unwritten?(n: number): boolean;
    /** Another server has the job: what this one still had to say is that server's now. */
    readonly lost?: boolean;
    /** Nearly no room is left: the work is wrapped up while its end can still be kept. */
    readonly full?: boolean;
}

export class MemoryRecord implements HandsRecord {
    readonly entries: RecordEntry[] = [];

    /** `after`: the last number already used elsewhere, so that no number is given twice. */
    constructor(private readonly after = 0) {}

    add(kind: string, data: Record<string, unknown>): number {
        const n = (this.entries.at(-1)?.n ?? this.after) + 1;
        this.entries.push({ ...data, n, at: new Date().toISOString(), kind });
        return n;
    }
}
