/**
 * One seamless Brick. The Brick that answers the chat does the work: the computer's terminal, files, browser and screen are its own
 * tools. No second agent, no job note.
 *
 * The loop holds these itself, whatever the model does:
 *  - a new message joins before the next step, and every tool call looks first: an action decided before the message is not run;
 *  - Stop ends the work and what it started, and that work never starts again by itself;
 *  - from Take over until Hand back nothing runs; after it the Brick carries on with what is unfinished;
 *  - nothing is said about a song that was not measured, no page goes out that was not opened as it is now.
 */
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { AIStreamChunk } from '../types';
import { describe, type Measured, unsupported } from './facts';
import { HANDS_RULES, HANDS_TOOLS } from './tools';
import {
    StepRefused,
    type ComputerStep,
    type HandsChat,
    type HandsFile,
    type HandsModel,
    type HandsRecord,
    type StepAction,
    type StepComputer,
    type StepRefusal,
    type Turn,
} from './types';

export interface Attachment {
    name: string;
    bytes: Buffer;
}

export interface Incoming {
    id: string;
    at: number;
    text: string;
    files: Attachment[];
}

export type Mark = 'changed course' | 'answered and carried on' | 'kept for afterwards';

export type StopKind = 'stopped' | 'paused' | 'taken over';

/** The lines the loop says itself. */
export interface LoopWords {
    stopped: string;
    modelFailed: string;
    stepLimit: string;
}

const WORDS: LoopWords = {
    stopped: 'Stopped. What I was doing is not finished.',
    modelFailed: 'I could not reach the model, so this is not finished.',
    stepLimit: 'I reached my step limit and saved where I was.',
};

export interface BrickHandsOptions {
    model: HandsModel;
    computer: StepComputer;
    record: HandsRecord;
    chat: HandsChat;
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
}

type LoopTurn = Turn & { picture?: string; record?: number };

interface Answer {
    content: string;
    reasoning: string;
    calls: { id: string; name: string; arguments: string }[];
    cut: boolean;
    truncated?: boolean;
    error?: string;
}

/** A command left running in the background. */
interface Job {
    step: string;
    done: boolean;
    output: string;
    told: boolean;
    call: string;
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
const TOOLS_DIR = '.universe/hands-tools';
/** Calls that can change what a look shows. */
const CHANGES = new Set(['run', 'write_file', 'make_page', 'repair_page', 'browser']);

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
export const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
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
    /** A pause or take over the model has not been told the end of yet. */
    private interrupted: { how: 'paused' | 'taken over'; from: string } | null = null;
    private resume?: () => void;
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

    constructor(private readonly options: BrickHandsOptions) {
        // Step ids are never used twice, also after a restart: they are counted from the record
        this.steps = options.record.entries.filter((e) => e.kind === 'step').length;
        // What was measured before is still known, by checksum
        for (const e of options.record.entries) {
            if (e.kind !== 'measured') continue;
            const found = e as unknown as Measured;
            this.known.push(found);
            this.measured.set(found.sha256, Promise.resolve(found));
        }
        if (options.remembers)
            this.messages.push({
                role: 'user',
                content: `(from the system, not the person) Your computer slept and this is a later session. From your record of this chat:\n${this.recall()}\nCommands and pages you had open may be gone. The disk was kept: look before you say what is on it.`,
            });
    }

    get working(): boolean {
        return this.running !== null;
    }

    /** A message from the person. It is written down at once; the loop picks it up before its next step. */
    say(text: string, files: Attachment[] = []): string {
        const message = { id: `m${randomUUID().slice(0, 6)}`, at: Date.now(), text, files };
        this.inbox.push(message);
        this.options.record.add('message', {
            id: message.id,
            text,
            files: files.map((f) => ({ name: f.name, sha256: sha256(f.bytes), bytes: f.bytes.length })),
        });
        // A long answer is stopped for a new message; a running command is not
        this.call.abort();
        this.wake();
        this.start();
        return message.id;
    }

    idle(): Promise<void> {
        return this.running ?? Promise.resolve();
    }

    /** Stop, Pause and Take over never wait for the model. */
    stop(how: StopKind = 'stopped'): void {
        if (this.control === 'gone') return;
        this.options.record.add('control', { how });
        // Nothing to stop: the next message starts as usual
        if (how === 'stopped' && !this.running) return;
        this.control = how;
        this.halts++;
        if (how === 'stopped') {
            this.stoppedAt = Date.now();
            this.interrupted = null;
        } else this.interrupted ??= { how, from: new Date().toISOString() };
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
        // Stop also ends a wait for the hand back
        if (how === 'stopped') this.resume?.();
        this.wake();
    }

    /** Hand back, or the end of a pause. */
    carryOn(): void {
        if (this.control !== 'taken over' && this.control !== 'paused') return;
        this.control = 'go';
        this.options.record.add('control', { how: 'carry on' });
        this.resume?.();
        this.wake();
    }

    private start(): void {
        this.running ??= this.work()
            .catch((error: unknown) => {
                this.options.record.add('failed', { error: error instanceof Error ? error.message : String(error) });
            })
            .finally(() => {
                this.running = null;
                // A message that came as the work was ending is not left lying
                if (this.inbox.length > 0 && this.control !== 'gone') this.start();
            });
    }

    private wake(): void {
        for (const waker of this.wakers.splice(0)) waker();
    }

    /** Ends at the next message, Stop, Pause, Take over or Hand back. */
    private woken(): Promise<void> {
        return new Promise((resolve) => this.wakers.push(resolve));
    }

    private recall(): string {
        const how: Record<string, string> = { stopped: 'Stop: that work is over', 'taken over': 'Take over', paused: 'Pause' };
        return this.options.record.entries
            .flatMap((e) => {
                if (e.kind === 'message') return [`${e.at} the person: ${e.text} ${JSON.stringify(e.files)}`];
                if (e.kind === 'sent') return [`${e.at} you: ${e.text} ${JSON.stringify(e.files)}`];
                if (e.kind === 'file') return [`${e.at} file ${e.path} (sha256 ${e.sha256}) from ${e.from}`];
                if (e.kind === 'control') return [`${e.at} the person pressed ${how[String(e.how)] ?? 'Hand back'}`];
                return [];
            })
            .join('\n');
    }

    /** Why a call decided before the person pressed something does not run. */
    private notRun(): string {
        const how = (this.control as string) === 'go' ? this.interrupted?.how : this.control;
        return `Not run: the person ${how === 'taken over' ? 'took over the screen' : how === 'paused' ? 'paused the work' : 'pressed Stop'}.`;
    }

    // ---- The computer ----

    private nextStep(kind: string): string {
        const id = `s${++this.steps}`;
        this.options.record.add('step', { id, what: kind });
        return id;
    }

    /** What the computer refused changes what the loop may do. */
    private refused(reason: StepRefusal): void {
        if (reason === 'person_has_it') {
            if (this.control === 'go') this.stop('taken over');
        } else if (reason === 'superseded' || reason === 'not_running' || reason === 'finish_pending') {
            // Another server has the work now, or it is over: this loop does nothing more
            this.control = 'gone';
            this.call.abort();
            for (const wait of this.waits) wait.abort('gone');
            this.wake();
        }
    }

    private async door(id: string, action: StepAction): Promise<ComputerStep> {
        try {
            return await this.options.computer.step(id, action);
        } catch (error) {
            if (error instanceof StepRefused) this.refused(error.reason);
            throw error;
        }
    }

    /** The computer is made ready once: its sign-in for code, and the programs that measure and look. */
    private ready(): Promise<void> {
        this.prepared ??= (async () => {
            await this.door(this.nextStep('setup'), { kind: 'setup' });
            const { scripts } = this.options;
            if (!scripts) return;
            for (const [name, source] of [
                ['measure-song.mjs', scripts.measureSong],
                ['open-page.mjs', scripts.openPage],
            ] as const) {
                const put = await this.door(this.nextStep('put'), { kind: 'put', path: `${TOOLS_DIR}/${name}`, data: Buffer.from(source).toString('base64') });
                if (put.state !== 'done') throw new Error('the computer could not be made ready');
            }
        })().catch((error) => {
            this.prepared = null;
            throw error;
        });
        return this.prepared;
    }

    private async step(action: StepAction): Promise<ComputerStep> {
        await this.ready();
        return this.door(this.nextStep(action.kind), action);
    }

    /** Ends a command and what it started. Where Orbit's own Stop or take over already did, it refuses, and that is fine. */
    private async end(step: string): Promise<void> {
        await this.options.computer.step(this.nextStep('end'), { kind: 'end', of: step }).catch(() => undefined);
    }

    /**
     * Starts a command (or one browser action) and waits for it to end, however long that takes. Stop, Pause and Take over end it at
     * once; a new message does not.
     */
    private async finish(action: StepAction & { kind: 'run' | 'browser' }): Promise<{ step: ComputerStep | null; ended: StopKind | null }> {
        const halts = this.halts;
        await this.ready();
        const wait = new AbortController();
        this.waits.add(wait);
        const aborted = new Promise<null>((resolve) => wait.signal.addEventListener('abort', () => resolve(null), { once: true }));
        const id = this.nextStep(action.kind);
        try {
            if (this.control !== 'go' || this.halts !== halts)
                return { step: null, ended: this.control === 'go' || this.control === 'gone' ? 'stopped' : this.control };
            const first = this.door(id, action);
            first.catch(() => undefined);
            let step = await Promise.race([first, aborted]);
            while (step?.state === 'running' && !wait.signal.aborted) {
                const look = this.door(this.nextStep('check'), { kind: 'check', of: id, waitSeconds: LOOK_SECONDS });
                look.catch(() => undefined);
                step = await Promise.race([look, aborted]);
            }
            if (!wait.signal.aborted) return { step, ended: null };
            await this.end(id);
            const why = wait.signal.reason as StopKind | 'gone';
            return { step: null, ended: why === 'gone' ? 'stopped' : why };
        } finally {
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

    private async get(path: string): Promise<Buffer> {
        const parts: Buffer[] = [];
        for (let offset = 0; ; offset += GET_PIECE) {
            const step = await this.step({ kind: 'get', path, offset, length: GET_PIECE });
            if (step.state !== 'done') throw new Error(step.missing ? `there is no file ${path}` : `cannot read ${path}`);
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
        const path = `inbox/${message.id}/${basename(file.name)}`;
        let problem = '';
        for (let attempt = 1; attempt <= 3; attempt++) {
            // Nothing is put on the computer while the person holds it or has paused: the copy goes on after
            while (this.control === 'taken over' || this.control === 'paused') await this.woken();
            const halts = this.halts;
            try {
                const sum = await this.put(path, file.bytes);
                this.options.record.add('file', { path, sha256: sum, from: `message ${message.id}` });
                // A song is measured as soon as it is there, so nobody waits for it later
                if (SOUND.test(path) && this.options.scripts) void this.measure(path, sum).catch(() => undefined);
                return `Attachment ${file.name} of ${message.id}: copied to your computer at ${path} and checked (sha256 ${sum}).`;
            } catch (error) {
                problem = error instanceof Error ? error.message : String(error);
                this.options.record.add('copy_failed', { name: file.name, attempt, problem });
                // A press during the copy is not a failure of the copy
                if (this.halts !== halts && (this.control as string) !== 'stopped') attempt--;
                else if (this.control !== 'go' || file.bytes.length > PUT_MOST) break;
            }
        }
        return `Attachment ${file.name} of ${message.id}: received, but copying it to your computer failed (${problem}). It is NOT on your computer; Universe still has it.`;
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
                        ? `Attachment ${file.name} is the very same file as the earlier one with this name.`
                        : `Attachment ${file.name} is a DIFFERENT file from the earlier one with the same name: nothing measured or made from that one holds for this one.`,
                );
            let line = '';
            const copying = this.copy(message, file).then((result) => {
                line = result;
            });
            // A small file is there at once; a big one or a sleeping computer must not hold up the first word
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([copying, new Promise((resolve) => (timer = setTimeout(resolve, 2500)))]);
            clearTimeout(timer);
            if (line) lines.push(line);
            else {
                lines.push(
                    `Attachment ${file.name}: received by Universe. Your computer is still starting or copying, so it is NOT on your computer yet. You will be told when it is there and checked; until then tell the person you have started, and wait by ending your turn.`,
                );
                const late: Promise<void> = copying.then(() => {
                    this.news.push(line);
                    this.copies.delete(late);
                });
                this.copies.add(late);
            }
        }
        if (joining) lines.push('(from the system: this arrived while you work. Deal with it in this answer, quickly; the rest of the work comes after.)');
        this.messages.push({ role: 'user', content: lines.join('\n') });
    }

    private async takeInbox(joining: boolean): Promise<number> {
        let taken = 0;
        while (this.inbox.length > 0) {
            const message = this.inbox.shift()!;
            this.asked.push(message.text);
            // Only a message that joins work already under way has to be placed; one that starts new work is that work
            if (joining) this.unmarked.add(message.id);
            await this.receive(message, joining);
            taken++;
        }
        if (this.news.length > 0) this.messages.push({ role: 'user', content: `(from the system, not the person) ${this.news.splice(0).join('\n')}` });
        return taken;
    }

    // ---- The model ----

    /** Older bulky tool output is set aside to a note; what the person said, files and sends are never touched. */
    private shorten(): void {
        // The last few pictures stay in sight, so two can be compared; older ones leave a note that they were seen
        const pictures = this.messages.filter((m) => m.picture);
        for (const old of pictures.slice(0, -PICTURES_KEPT)) {
            old.content = `(you looked at ${old.picture} here; the picture itself is set aside)`;
            delete old.picture;
        }
        const room = this.options.roomChars ?? 120_000;
        let used = 0;
        for (let i = this.messages.length - 1; i >= 0; i--) {
            const message = this.messages[i];
            if (message.role !== 'tool' || typeof message.content !== 'string') continue;
            used += message.content.length;
            if (used > room && message.content.length > 600)
                message.content = `${message.content.slice(0, 300)}\n[set aside: the whole result is record entry ${String(message.record)}]`;
        }
    }

    private async ask(purpose: string): Promise<Answer> {
        this.call = new AbortController();
        const nothing: Answer = { content: '', reasoning: '', calls: [], cut: true };
        if (this.inbox.length > 0 || this.control !== 'go') return nothing;
        this.shorten();
        const turns: Turn[] = this.messages.map(({ record: _record, picture: _picture, ...turn }) => turn);
        const system = this.options.instructions ? `${this.options.instructions}\n\n${HANDS_RULES}` : HANDS_RULES;
        const started = Date.now();
        let content = '';
        let reasoning = '';
        let meta: AIStreamChunk['metadata'];
        let failed: string | undefined;
        const calls = new Map<string, { id: string; name: string; arguments: string }>();
        try {
            for await (const chunk of this.options.model.stream(system, turns, HANDS_TOOLS, this.call.signal, purpose)) {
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
            if (!this.call.signal.aborted) failed = error instanceof Error ? error.message : String(error);
        }
        const cut = this.call.signal.aborted;
        if (!cut && meta?.error) failed = meta.errorText ?? 'the model did not answer';
        this.options.record.add('model_call', {
            purpose,
            ms: Date.now() - started,
            cut,
            calls: [...calls.values()].map((c) => c.name),
            ...(failed ? { error: failed } : {}),
        });
        return {
            content,
            reasoning,
            calls: [...calls.values()].filter((c) => c.name),
            cut,
            truncated: meta?.truncated === true,
            ...(failed ? { error: failed } : {}),
        };
    }

    // ---- Facts and pages ----

    /** One measurement for one checksum. */
    private measure(path: string, sum: string): Promise<Measured> {
        const have = this.measured.get(sum);
        if (have) return have;
        const making = this.command(`node ${TOOLS_DIR}/measure-song.mjs ${quote(path)}`, 180).then((step) => {
            if (step.exitCode !== 0) throw new Error((step.stderr ?? '').split('\n').find((line) => line.startsWith('Error')) ?? 'it could not be measured');
            const found = JSON.parse(step.stdout ?? '') as Measured;
            this.known.push(found);
            this.options.record.add('measured', { path, ...found });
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
            pictures: { of: string; data: string }[];
        };
        page.problems = [...seen.problems];
        if (song) {
            const sum = (await this.sums([song])).trim();
            const facts = await this.measure(song, sum).catch(() => null);
            const shown = Object.values(seen.seen)
                .map((s) => s.text ?? '')
                .join('\n');
            page.problems.push(...unsupported(`${source.replace(/data:[^"')]{500,}/g, '')}\n${shown}`, facts ? [facts] : [], { page: true }));
        }
        page.sums = await this.sums([path, ...page.files]);
        page.checks++;
        page.sent = false;
        this.pages.set(path, page);
        // The last look on each screen is enough to judge it
        for (const kind of ['desktop', 'phone']) {
            const picture = [...seen.pictures].reverse().find((p) => p.of.startsWith(kind));
            if (picture) this.shots.push({ of: `${basename(path)}, ${picture.of}`, url: `data:image/jpeg;base64,${picture.data}` });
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
            return `CHECK PASSED on desktop and phone${page.song ? `: it opens, and it plays ${page.song}` : ': it opens'}.${older}\nSend it now, with these files: ${with_}.${page.touched ? '' : ' Only if the pictures below show something plainly broken, such as text that cannot be read, make one repair_page first. Taste is not a fault.'}`;
        const list = page.problems.map((p) => `- ${p}`).join('\n');
        if (page.checks >= MOST_CHECKS)
            return `CHECK ${page.checks} still found:\n${list}\nThat was the last repair. Send it with these files: ${with_}, and tell the person plainly what does not work.${older}`;
        return `CHECK FOUND FAULTS:\n${list}${older}\nRepair all of them in one repair_page. Leave the rest as it is.`;
    }

    /** The loop's own rule for building: build once, check once, repair what is broken, deliver. Null when the call may run. */
    private notNow(name: string, args: Record<string, unknown>): string | null {
        if (['send', 'mark_message', 'read_record'].includes(name)) return null;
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
            const answer = await this.door(step, { kind: 'run', command, background: true });
            if (this.halts !== halts) {
                await this.end(step);
                return told(null, this.control === 'go' || this.control === 'gone' ? 'taken over' : this.control);
            }
            if (answer.state !== 'running') return told(answer, null);
            const id = `j${step.slice(1)}`;
            this.jobs.set(id, { step, done: false, output: '', told: false, call: this.current?.call ?? '' });
            return `started as ${id}`;
        }
        const { step, ended } = await this.finish({ kind: 'run', command, timeoutSeconds: Math.min(Number(args.timeout_seconds) || 120, 900) });
        return told(step, ended);
    }

    /** One look at a background command, waiting at most `seconds` for its end. */
    private async look(job: Job, seconds: number): Promise<void> {
        if (job.done) return;
        const step = await this.step({ kind: 'check', of: job.step, waitSeconds: seconds });
        if (step.state === 'running' || job.done) return;
        job.done = true;
        job.output = told(step, null);
    }

    private async send(args: Record<string, unknown>): Promise<string> {
        const halts = this.halts;
        const text = String(args.text ?? '');
        const paths = [...((args.files as string[] | undefined) ?? [])];
        // Nothing about a song goes out as a fact that no measurement backs
        const unbacked = this.newestSong() ? unsupported(text, this.known) : [];
        if (unbacked.length > 0) return `Not sent. ${unbacked.join(' ')} Correct it or say you are not sure, and send again.`;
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
        if (this.control !== 'go' || this.halts !== halts) return 'Not sent: the person stopped, paused or took over.';
        if (this.inbox.length > 0) return 'Not sent: a new message arrived first. Read it, then decide again.';
        await this.options.chat.say(text, files);
        this.options.record.add('sent', { text, files: files.map((f) => ({ name: f.name, sha256: f.sha256, bytes: f.bytes.length })) });
        for (const path of paths) {
            const page = this.pages.get(path);
            if (page) Object.assign(page, { sent: true, checks: 0, touched: false });
        }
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
                const kind = /\.(png|jpe?g|webp)$/i.exec(path)?.[1].toLowerCase();
                if (kind) {
                    this.shots.push({ of: path, url: `data:image/${kind === 'jpg' ? 'jpeg' : kind};base64,${(await this.get(path)).toString('base64')}` });
                    return 'The picture is shown to you below.';
                }
                return told(await this.command(`tail -c +${Math.max(0, Number(args.offset) || 0) + 1} -- ${quote(path)} | head -c 20000`), null);
            }
            case 'measure_song': {
                if (!this.options.scripts) return 'songs cannot be measured here';
                const path = String(args.path);
                return describe(await this.measure(path, (await this.sums([path])).trim()));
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
                const { step, ended } = await this.finish({ kind: 'browser', ...(args as { action: 'text' }) });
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
            case 'read_record': {
                const words = String(args.words ?? '')
                    .toLowerCase()
                    .split(/\s+/)
                    .filter(Boolean);
                const found = record.entries.filter(
                    (e) => e.kind !== 'model_call' && e.kind !== 'step' && words.every((w) => JSON.stringify(e).toLowerCase().includes(w)),
                );
                return (
                    found
                        .slice(-40)
                        .map((e) => JSON.stringify(e).slice(0, 700))
                        .join('\n') || 'nothing in the record'
                );
            }
            case 'mark_message':
                if (!this.unmarked.delete(String(args.id))) return 'no unmarked message with that id';
                record.add('mark', { id: String(args.id), mark: String(args.mark) });
                return 'marked';
            default:
                return 'no such tool';
        }
    }

    // ---- The loop ----

    private async work(): Promise<void> {
        const { record, chat } = this.options;
        const words = this.options.words ?? WORDS;
        const say = async (text: string) => {
            await chat.say(text, []);
            record.add('sent', { text, files: [] });
        };
        this.asked = [];
        let purpose = 'start';
        // A message that starts work, or follows a Stop, is that work; later ones join it
        let joining = false;
        let reminded = 0;
        let placing = false;
        let spoke = false;
        let silent = 0;
        let lengthCuts = 0;
        let justSent = false;
        // How often the very same look was taken in the last minute, with nothing done in between that could change it
        const looked = new Map<string, { times: number; since: number }>();
        // When the person last got something, or the model was last reminded that they wait
        let given = Date.now();
        for (let turn = 1; turn <= (this.options.maxSteps ?? 200); turn++) {
            if (this.control === 'gone') return;
            if (this.control === 'paused' || this.control === 'taken over') await new Promise<void>((resolve) => (this.resume = resolve));
            // Said also when the hand back came before the loop got here
            if (this.interrupted && (this.control as string) === 'go') {
                const { how, from } = this.interrupted;
                this.interrupted = null;
                if (this.asked.length > 0) {
                    this.messages.push({
                        role: 'user',
                        content: `(from the system, not the person) ${how === 'paused' ? `The person paused you from ${from} to ${new Date().toISOString()} and has now let you go on.` : `The person had the screen from ${from} to ${new Date().toISOString()} and has now handed the computer back to you. You have control again; the screen may look different.`} Nothing was cancelled. What they asked is not finished yet: ${this.asked.map((a) => `“${a}”`).join(' and ')}. Carry on with it now, from where you were, and do an interrupted step again. Do not ask whether to go on.`,
                    });
                    given = Date.now();
                }
            }
            if (this.control === 'stopped') {
                record.add('stopped', {});
                await say(words.stopped);
                this.control = 'go';
                // What was sent before Stop belongs to the stopped work; what came after it is new
                for (const message of this.inbox.splice(0, this.inbox.filter((m) => m.at <= this.stoppedAt).length)) {
                    this.asked.push(message.text);
                    await this.receive(message);
                }
                this.messages.push({
                    role: 'user',
                    content: `(from the system, not the person) The person pressed Stop at ${new Date(this.stoppedAt).toISOString()}, and was told: “${words.stopped}” It was their choice, not a fault or a time limit. This work is over: ${this.asked.map((a) => `“${a}”`).join(' and ')}. Its commands were ended. Do not start it again, repeat it or finish it, unless a later message asks for it. Go only by what they write next.`,
                });
                this.asked = [];
                this.unmarked.clear();
                this.jobs.forEach((job) => (job.told = true));
                this.pages.forEach((page) => (page.sent = true));
                if (this.inbox.length === 0) return;
                joining = false;
            }
            const arrived = await this.takeInbox(joining);
            if (arrived > 0 && joining) {
                purpose = 'after a new message';
                // What was made so far may no longer be what they want: nothing has to go out first, and repairs count anew
                this.pages.forEach((page) => Object.assign(page, { sent: true, checks: 0, touched: false }));
                spoke = false;
                silent = 0;
                given = Date.now();
            }
            joining = true;
            if ((this.control as string) !== 'go') continue;
            const halts = this.halts;
            const answer = await this.ask(purpose);
            purpose = 'continue';
            if (answer.cut) continue;
            if (answer.error) {
                record.add('failed', { error: answer.error });
                await say(words.modelFailed);
                return;
            }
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
            const unbacked = answer.content.trim() && this.newestSong() ? unsupported(answer.content, this.known) : [];
            if (unbacked.length > 0) record.add('not_shown', { text: answer.content, why: unbacked });
            if (answer.content.trim() && !placing && !echo && unbacked.length === 0) {
                spoke = true;
                await say(answer.content);
            }
            let last = false;
            justSent = answer.calls.some((c) => c.name === 'send') && answer.calls.every((c) => c.name === 'send' || c.name === 'mark_message');
            for (const call of answer.calls) {
                // Before every tool call: newer input, Stop, Pause and Take over come first. The loop does this, not the model
                let result: string;
                if ((this.control as string) !== 'go' || this.halts !== halts) result = this.notRun();
                else if (this.inbox.length > 0 && call.name !== 'mark_message') result = 'Not run: a new message arrived first. Read it, then decide again.';
                else if (!parses(call.arguments)) result = 'Not run: the call was cut off and its input could not be read.';
                else {
                    const args = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
                    const exact = call.name + JSON.stringify(call.name === 'run' ? args.command : args);
                    const held = this.stopped.delete(exact)
                        ? 'Not run: this is exactly what the person stopped. Only if a message from them after the Stop asks for it, call it again.'
                        : this.notNow(call.name, args);
                    this.current = { call: exact };
                    if (CHANGES.has(call.name)) looked.clear();
                    const same = looked.get(call.name + call.arguments);
                    const now = same && Date.now() - same.since < 60_000 ? same : { times: 0, since: Date.now() };
                    const times = ++now.times;
                    looked.set(call.name + call.arguments, now);
                    record.add('step_started', { call: call.id, tool: call.name });
                    try {
                        result = held
                            ? held
                            : times > 3
                              ? 'Not run: you already did exactly this three times and nothing you did has changed it since. Use what you saw, and finish or do something else.'
                              : await this.tool(call.name, args);
                    } catch (error) {
                        result =
                            error instanceof StepRefused
                                ? error.reason === 'control_changed'
                                    ? 'Not run: the computer changed hands since you last looked. Look at it again, then decide.'
                                    : error.reason === 'person_has_it'
                                      ? 'Not run: the person took over the screen.'
                                      : `Not run: the computer did not take it (${error.reason}).`
                                : `failed: ${error instanceof Error ? error.message : String(error)}`;
                    }
                    this.current = null;
                }
                if (call.name === 'send') {
                    spoke = true;
                    given = Date.now();
                    last = result.startsWith('sent') && parses(call.arguments) && (JSON.parse(call.arguments) as { last?: boolean }).last === true;
                } else {
                    if (!spoke && ++silent === 2)
                        result +=
                            '\n(from the system: you have said nothing yet about this. If there is more to do, send one short line about what you are doing.)';
                    if (Date.now() - given > STUDY_MS) {
                        given = Date.now();
                        result +=
                            '\n(from the system: the person has been waiting a while. If something is to be made, stop studying: make the whole first version now from what you know, open it once, and send it. If you are only waiting for time to pass, carry on.)';
                    }
                }
                const n = record.add('result', { call: call.id, tool: call.name, result: clip(result) });
                this.messages.push({ role: 'tool', tool_call_id: call.id, content: result, record: n });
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
            if (unbacked.length > 0) {
                this.messages.push({
                    role: 'user',
                    content: `(from the system, not the person) Your words were not shown to the person. ${unbacked.join(' ')} Correct it or say you are not sure.`,
                });
                if (!last) continue;
            }
            if ((answer.calls.length === 0 || last) && this.inbox.length === 0) {
                // A command left running in the background, or a copy on its way, is waited for: no model call is spent on waiting
                const left = [...this.jobs].filter(([, job]) => !job.told);
                if (left.length > 0 && this.copies.size === 0 && this.news.length === 0) {
                    while (left.every(([, job]) => !job.done) && this.news.length === 0 && this.inbox.length === 0 && (this.control as string) === 'go') {
                        // A computer that does not answer is not asked again at once
                        const looks = left.map(([, job]) => this.look(job, LOOK_SECONDS).catch(() => new Promise((resolve) => setTimeout(resolve, 2000))));
                        await Promise.race([Promise.race(looks), this.woken()]);
                    }
                    for (const [id, job] of left.filter(([, job]) => job.done && !job.told)) {
                        job.told = true;
                        this.news.push(
                            `The background command ${id} ended: ${job.output}\n(If this changes nothing for the person, end your turn without a word.)`,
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
                if (this.unmarked.size === 0 || reminded >= 2) return;
                reminded++;
                placing = true;
                this.messages.push({
                    role: 'user',
                    content: `(from the system, not the person) Mark these messages before you finish: ${[...this.unmarked].join(', ')}`,
                });
            }
        }
        record.add('step_limit', {});
        await say(words.stepLimit);
    }
}
