// Spoken turns (device link contract v2.2, parts 6, 8 and 9). The gateway holds one recording per device in memory,
// checks it is whole, hands it to the bot server with Orbit's one-time ticket, and tells the board how the turn goes.
//
//   turn ─▶ turn_go ─▶ binary frames ─▶ turn_end ─▶ turn_state… ─▶ answer ─▶ sound, frames, sound_end ─▶ turn_done
//
// An answer with `ask` leaves the turn open: the board sends `turn_say`, or is told `ask_over` when it was answered in the
// chat. After a yes the same turn goes on: turn_state working, then one more answer.
//
// Before anything about a turn is sent, Orbit is asked whether it is still live: a seat taken off, a Brick handed over
// or a link ended means nothing more reaches the board. Nothing here is written down or logged; a recording is dropped
// when its turn ends or a minute after its board has gone.
import { createHash } from "node:crypto";
import type { BotServer, BotView } from "./botServer.ts";
import type { Counts } from "./log.ts";
import { cleanText, type DeviceMessage, MAX_FRAME_BYTES } from "./messages.ts";
import type { Orbit } from "./orbit.ts";

export interface TurnTimings {
    /** How long a turn waits for its board to come back. */
    keptMs: number;
    /** The longest a turn is held at all. */
    lifeMs: number;
    /** A ticket older than this is asked for again before it is used (Orbit's lasts 60 seconds). */
    ticketFreshMs: number;
    /** Between tries at a server that did not answer. */
    retryMs: number;
}

export const DEFAULT_TURN_TIMINGS: TurnTimings = {
    keptMs: 60_000,
    lifeMs: 15 * 60_000,
    ticketFreshMs: 45_000,
    retryMs: 2000,
};

export interface TurnLimits {
    /** Every recording held at once, by the size each said it would be. */
    maxHeldBytes: number;
    /** New turns in ten minutes, for one device and for one address. */
    perDevice: number;
    perAddress: number;
}

export const DEFAULT_TURN_LIMITS: TurnLimits = { maxHeldBytes: 64 * 1024 * 1024, perDevice: 30, perAddress: 120 };

const WINDOW_MS = 10 * 60_000;
/** Tries at a server before the turn is given up. */
const TRIES = 3;
/** Stops kept for one device whose turns were not held. */
const MAX_STOPPED = 32;
/** Orbit takes a recording a little over its longest, as the length is only measured later. */
const SLACK_SECONDS = 5;
const CAPTION_MAX = 200;
/** The name of a thing to make, and of what waits for a tap. */
const ASK_MAX = 32;
const REASONS = new Set(["too-long", "limit", "busy", "no-hearing", "no-brick", "unknown", "failed"]);
const MADE = new Set(["page", "picture", "file", "brick"]);

/** The most frames a recording may come in: far smaller ones than a board sends, and not a byte at a time. */
export const maxFramesFor = (bytes: number): number => Math.ceil(bytes / 64) + 32;

/** As the bot server counts it: 64 kbit/s, far above what the board records at, and the file's own headers. */
export const maxBytesFor = (seconds: number): number => seconds * 8000 + 16 * 1024;

/** The connection a turn talks through. */
export interface DevicePort {
    readonly address: string | null;
    publicKey(): string;
    open(): boolean;
    send(message: Record<string, unknown>): void;
    /** False when it did not go. */
    sendSound(chunk: Buffer): Promise<boolean>;
    /** Runs `work` with nothing else sending binary frames. */
    exclusive<T>(work: () => Promise<T>): Promise<T>;
    /** Something may have changed for the device: ask Orbit now instead of at the next look. */
    lookAgain(): void;
    /** The device's token at Orbit, while it is linked. */
    token(): string | undefined;
    /** Orbit did not take the token: have the device sign in again. */
    tokenRefused(): void;
}

type Start = Extract<DeviceMessage, { t: "turn" }>;

interface Turn {
    readonly publicKey: string;
    readonly name: string;
    readonly seat: string;
    readonly sha256: string;
    readonly seconds: number;
    readonly bytes: number;
    /** Made once, at the size the turn said: however small the frames, it holds no more than that. */
    recording: Buffer;
    held: number;
    frames: number;
    /** `sending`: on its way to the bot server, which has not taken it yet. A board that comes back only attaches. */
    state: "receiving" | "sending" | "sent" | "answered" | "over";
    ticket: string;
    /** When the board named the turn, by this server's clock: the earliest it is known here. */
    readonly beganAt: number;
    ticketAt: number;
    /** Every ticket the sound went to the bot server with: each is told of a stop, whatever it answered. */
    readonly submitted: string[];
    port?: DevicePort;
    /** Goes up to end the look that is running. */
    look: number;
    /** What the board was last told. */
    told?: string;
    resubmitted: boolean;
    /** The board was asked "shall I make it?" and its buttons may be showing. */
    asked?: boolean;
    /** Its `turn_done` for the question went to the bot server: once. */
    heardSent?: boolean;
    /** What it answered, which counts once. */
    said?: "yes" | "no" | "later";
    life: NodeJS.Timeout;
    kept?: NodeJS.Timeout;
}

/** What Orbit says to an ask for a ticket. */
type Ticket = { ticket: string; longestSeconds: number } | { reason: string };

export class Turns {
    private readonly byDevice = new Map<string, Turn>();
    private readonly starts = new Map<string, { since: number; count: number }>();
    /** The turns a device stopped that were not held: the start of any of them may still be waiting on Orbit. */
    private readonly stopped = new Map<string, Set<string>>();
    /** Hand overs and stops on their way to the bot server, so a shutdown waits for them. */
    private readonly submitting = new Set<Promise<number>>();
    private readonly stopping = new Set<Promise<void>>();
    private heldBytes = 0;
    private closed = false;

    constructor(
        private readonly orbit: Orbit,
        private readonly bot: BotServer | null,
        private readonly counts: Counts,
        private readonly timings: TurnTimings = DEFAULT_TURN_TIMINGS,
        private readonly limits: TurnLimits = DEFAULT_TURN_LIMITS
    ) {}

    /** Shutting down: the bot server is told to stop what it is working on, and that is waited for. */
    async close(): Promise<void> {
        this.closed = true;
        for (const turn of [...this.byDevice.values()]) this.end(turn);
        this.starts.clear();
        this.stopped.clear();
        // A sound still on its way is stopped again once it has arrived
        await Promise.allSettled([...this.submitting]);
        await Promise.allSettled([...this.stopping]);
    }

    /** `turn`: a new one, or one whose sound stopped half way. */
    async start(port: DevicePort, message: Start): Promise<void> {
        const name = message.turn;
        const earlier = this.byDevice.get(port.publicKey());
        if (earlier?.name === name) {
            if (earlier.sha256 !== message.sha256 || earlier.seat !== message.seat || earlier.bytes !== message.bytes)
                return this.no(port, name, "failed");
            this.attach(earlier, port);
            return port.send({ t: "turn_go", turn: name, have: earlier.held });
        }
        if (!this.bot) return this.no(port, name, "failed");
        // One turn at a time: a new one ends the one before
        if (earlier) this.end(earlier);
        if (!this.mayStart(port) || this.heldBytes + message.bytes > this.limits.maxHeldBytes)
            return this.no(port, name, "busy");

        const asked = await this.ticket(port, message);
        // Stopped while Orbit was answering, or before this was looked at: nothing is held and nothing is said
        if (this.closed || !port.open() || this.stopped.get(port.publicKey())?.has(name)) return;
        if ("reason" in asked) return this.no(port, name, asked.reason);
        if (message.bytes > maxBytesFor(Math.min(message.seconds, asked.longestSeconds + SLACK_SECONDS)))
            return this.no(port, name, "too-long");
        // Asked again while Orbit was answering
        if (this.byDevice.has(port.publicKey()) || this.heldBytes + message.bytes > this.limits.maxHeldBytes)
            return this.no(port, name, "busy");

        const turn: Turn = {
            publicKey: port.publicKey(),
            name,
            seat: message.seat,
            sha256: message.sha256,
            seconds: message.seconds,
            bytes: message.bytes,
            recording: Buffer.alloc(message.bytes),
            held: 0,
            frames: 0,
            state: "receiving",
            ticket: asked.ticket,
            ticketAt: Date.now(),
            submitted: [],
            beganAt: Date.now(),
            port,
            look: 0,
            resubmitted: false,
            life: setTimeout(() => this.end(turn), this.timings.lifeMs),
        };
        turn.life.unref?.();
        this.byDevice.set(turn.publicKey, turn);
        this.heldBytes += turn.bytes;
        this.counts.add("turn_started");
        port.send({ t: "turn_go", turn: name, have: 0 });
    }

    /** A binary frame. False when no sound is expected, or it holds none. */
    sound(port: DevicePort, chunk: Buffer): boolean {
        const turn = this.byDevice.get(port.publicKey());
        // Frames still on their way when the turn was turned down are let fall
        if (!turn) return this.starts.has(port.publicKey());
        if (turn.port !== port || turn.state !== "receiving" || chunk.byteLength === 0) return false;
        if (turn.held + chunk.byteLength > turn.bytes || ++turn.frames > maxFramesFor(turn.bytes)) {
            this.no(port, turn.name, "failed");
            this.end(turn);
            return true;
        }
        turn.recording.set(chunk, turn.held);
        turn.held += chunk.byteLength;
        return true;
    }

    /** `turn_end`: the sound is checked whole, then handed over. */
    async finish(port: DevicePort, name: string): Promise<void> {
        const turn = this.find(port, name);
        if (!turn) return this.no(port, name, "unknown");
        this.attach(turn, port);
        // Sent again, after the answer to it was lost
        if (turn.state !== "receiving") return this.follow(turn);
        if (turn.held !== turn.bytes || createHash("sha256").update(turn.recording).digest("hex") !== turn.sha256) {
            this.no(port, name, "failed");
            return this.end(turn);
        }
        turn.state = "sending";
        const reason = await this.handOver(turn, port);
        // Stopped while the sound was on its way
        if (this.byDevice.get(turn.publicKey) !== turn) return;
        // Says only that the sound could not be taken, nothing of the Brick
        if (reason) {
            this.no(turn.port ?? port, name, reason);
            return this.end(turn);
        }
        turn.state = "sent";
        this.counts.add("turn_sent");
        this.follow(turn);
    }

    /** `turn_ask`, after a drop: how it stands, and the answer again when there is one. */
    ask(port: DevicePort, name: string): void {
        const turn = this.find(port, name);
        if (!turn || turn.state === "receiving") return this.no(port, name, "unknown");
        this.attach(turn, port);
        this.follow(turn);
    }

    /** `turn_stop`, the moment it arrives: nothing more of this turn is sent. */
    halt(port: DevicePort, name: string): void {
        const turn = this.find(port, name);
        if (!turn) {
            let names = this.stopped.get(port.publicKey());
            if (!names) this.stopped.set(port.publicKey(), (names = new Set()));
            names.add(name);
            // Far more than a board can have waiting: the oldest goes
            if (names.size > MAX_STOPPED) names.delete(names.values().next().value!);
            return;
        }
        this.counts.add("turn_stopped");
        this.end(turn);
    }

    /** `turn_done`: shown and played. */
    done(port: DevicePort, name: string, whole = false): void {
        const turn = this.find(port, name);
        if (!turn) return;
        // The question was heard, or cut short: the turn stays open for the buttons
        if (turn.asked && !turn.said) {
            if (!turn.heardSent) void this.bot?.tell(turn.ticket, "done", whole);
            turn.heardSent = true;
            return;
        }
        // Said of the question, arriving while what they said yes to is being made
        if (turn.said === "yes" && turn.state !== "answered") return;
        if (turn.state === "answered") void this.bot?.tell(turn.ticket, "done", whole);
        turn.state = "over";
        this.forget(turn);
    }

    /** `turn_say`: their button under the question. Only after a question, and once for it. */
    async say(port: DevicePort, name: string, say: "yes" | "no" | "later"): Promise<void> {
        const turn = this.find(port, name);
        if (!turn || !turn.asked || turn.said || !this.bot) return;
        turn.said = say;
        this.attach(turn, port);
        // The look for the buttons ends here
        turn.look++;
        const taken = await this.bot.say(turn.ticket, say);
        if (this.byDevice.get(turn.publicKey) !== turn) return;
        if (say === "yes" && taken) {
            turn.asked = false;
            turn.state = "sent";
            return this.follow(turn);
        }
        // The card stays in their chat
        if (say === "yes") this.no(turn.port ?? port, name, "failed");
        turn.state = "over";
        this.forget(turn);
    }

    /** The question was answered somewhere else, or is gone: the buttons go, and nothing more comes of this turn. */
    private askOver(turn: Turn, port: DevicePort): void {
        port.send({ t: "ask_over", turn: turn.name });
        turn.state = "over";
        this.forget(turn);
    }

    /** The connection is gone: nothing more reaches it, and the turn waits a minute for the board. */
    gone(port: DevicePort): void {
        this.stopped.delete(port.publicKey());
        const turn = this.byDevice.get(port.publicKey());
        if (!turn || turn.port !== port) return;
        turn.port = undefined;
        turn.look++;
        clearTimeout(turn.kept);
        turn.kept = setTimeout(() => this.end(turn), this.timings.keptMs);
        turn.kept.unref?.();
    }

    private find(port: DevicePort, name: string): Turn | undefined {
        const turn = this.byDevice.get(port.publicKey());
        return turn?.name === name ? turn : undefined;
    }

    private attach(turn: Turn, port: DevicePort): void {
        clearTimeout(turn.kept);
        turn.port = port;
    }

    /** Ends a turn that is not finished: the bot server makes nothing more for it. */
    private end(turn: Turn): void {
        if (this.byDevice.get(turn.publicKey) !== turn) return;
        if (turn.state !== "over") for (const ticket of turn.submitted) this.stopAt(ticket);
        turn.state = "over";
        this.forget(turn);
    }

    private stopAt(ticket: string): void {
        if (!this.bot) return;
        const told = this.bot.tell(ticket, "stop");
        this.stopping.add(told);
        void told.finally(() => this.stopping.delete(told));
    }

    private forget(turn: Turn): void {
        if (this.byDevice.get(turn.publicKey) !== turn) return;
        this.byDevice.delete(turn.publicKey);
        this.heldBytes -= turn.bytes;
        turn.look++;
        turn.recording = Buffer.alloc(0);
        turn.port = undefined;
        clearTimeout(turn.life);
        clearTimeout(turn.kept);
    }

    private no(port: DevicePort, turn: string, reason: string, resetsAt?: string): void {
        this.counts.add(reason === "failed" ? "turn_failed" : "turn_refused");
        port.send({ t: "turn_no", turn, reason, ...(resetsAt ? { resetsAt } : {}) });
    }

    /** Counts a new turn against its device and its address. */
    private mayStart(port: DevicePort): boolean {
        const now = Date.now();
        if (this.starts.size > 10_000)
            for (const [key, window] of this.starts) if (now - window.since >= WINDOW_MS) this.starts.delete(key);
        const counted = (key: string, most: number) => {
            let window = this.starts.get(key);
            if (!window || now - window.since >= WINDOW_MS) this.starts.set(key, (window = { since: now, count: 0 }));
            return ++window.count <= most;
        };
        const device = counted(port.publicKey(), this.limits.perDevice);
        const address = counted(`@${port.address ?? ""}`, this.limits.perAddress);
        return device && address;
    }

    private async ticket(
        port: DevicePort,
        turn: Pick<Turn, "seat" | "sha256" | "seconds"> & { turn: string }
    ): Promise<Ticket> {
        const token = port.token();
        if (!token) return { reason: "busy" };
        const answer = await this.orbit.call("turn", {
            token,
            seat: turn.seat,
            turn: turn.turn,
            contentHash: turn.sha256,
            seconds: turn.seconds,
        });
        if (answer.kind === "refused") port.tokenRefused();
        if (answer.kind !== "ok") return { reason: "busy" };
        const { ticket, longestSeconds, reason } = answer.data;
        if (typeof ticket === "string" && typeof longestSeconds === "number") return { ticket, longestSeconds };
        return { reason: typeof reason === "string" && REASONS.has(reason) ? reason : "failed" };
    }

    /** Null when the bot server has the sound, else why not. */
    private async handOver(turn: Turn, port: DevicePort): Promise<string | null> {
        for (let attempt = 1; ; attempt++) {
            if (Date.now() - turn.ticketAt >= this.timings.ticketFreshMs || !turn.ticket) {
                const fresh = await this.ticket(turn.port ?? port, {
                    seat: turn.seat,
                    sha256: turn.sha256,
                    seconds: turn.seconds,
                    turn: turn.name,
                });
                if ("reason" in fresh) return fresh.reason;
                turn.ticket = fresh.ticket;
                turn.ticketAt = Date.now();
            }
            if (this.byDevice.get(turn.publicKey) !== turn) return "failed";
            const ticket = turn.ticket;
            turn.submitted.push(ticket);
            const sending = this.bot!.submit(ticket, turn.recording, Date.now() - turn.beganAt).then((status) => {
                // Stopped or ended meanwhile. The stop sent then may have overtaken the sound, and an answer that was lost
                // does not say the sound was not taken, so this ticket is told again
                if (this.byDevice.get(turn.publicKey) !== turn) this.stopAt(ticket);
                return status;
            });
            this.submitting.add(sending);
            const status = await sending.finally(() => this.submitting.delete(sending));
            if (this.byDevice.get(turn.publicKey) !== turn) return "failed";
            if (status === 202) return null;
            if (status === 413) return "too-long";
            if (status === 429) return "busy";
            if (attempt >= TRIES) return "failed";
            // A ticket is good once: any other try needs a new one
            turn.ticket = "";
            await this.pause();
        }
    }

    private pause(): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, this.timings.retryMs).unref?.());
    }

    /** Whether Orbit still lets this turn be told to the board. Null when it could not be asked: nothing is sent then. */
    private async live(turn: Turn, port: DevicePort): Promise<boolean | null> {
        for (let attempt = 1; attempt <= TRIES; attempt++) {
            const token = port.token();
            if (!token || !port.open()) return null;
            const answer = await this.orbit.call("turn-live", { token, turn: turn.name });
            if (answer.kind === "ok") {
                if (answer.data.live === true) return true;
                // Only a plain no ends the turn. Anything else is no answer, and it is asked again
                if (answer.data.live === false) {
                    this.end(turn);
                    return false;
                }
            }
            if (answer.kind === "refused") {
                port.tokenRefused();
                return null;
            }
            await this.pause();
        }
        return null;
    }

    /**
     * For what would be lost if it were not sent now: asks until Orbit answers, while this look at the turn goes on. The
     * board leaving, a stop or the turn's own life ends it. False is also a look that is over.
     */
    private async confirmed(turn: Turn, port: DevicePort, current: () => boolean): Promise<boolean> {
        while (current()) {
            const live = await this.live(turn, port);
            if (live !== null) return live;
            await this.pause();
        }
        return false;
    }

    /** Looks at the turn at the bot server and passes on what changes, while the board is there. */
    private follow(turn: Turn): void {
        // A sound still on its way is followed once it has arrived, on whichever connection the board is on by then
        if (!turn.port || turn.state === "sending") return;
        const look = ++turn.look;
        turn.told = undefined;
        void this.watch(turn, look).catch(() => {
            this.counts.add("failed");
            this.end(turn);
        });
    }

    private async watch(turn: Turn, look: number): Promise<void> {
        const port = turn.port!;
        const current = () => !this.closed && turn.look === look && port.open();
        let after = 0;
        let trouble = 0;
        /** The question went to the board on this look, so the turn's view is watched for its end. */
        let asking = false;
        while (current()) {
            const found = await this.bot!.look(turn.ticket, after);
            if (!current()) return;
            if (found.kind !== "ok") {
                // A question does not outlive the server that asked it
                if (found.kind === "gone" && asking) return this.askOver(turn, port);
                // Restarted, and the sound is still here: hand it over once more. Orbit counts the turn once
                // After a yes it is not: they would be asked the same again, with buttons that do nothing
                if (found.kind === "gone" && !turn.resubmitted && !turn.said) {
                    turn.resubmitted = true;
                    turn.ticket = "";
                    turn.state = "sending";
                    const reason = await this.handOver(turn, port);
                    if (this.byDevice.get(turn.publicKey) !== turn) return;
                    // The board may be on another connection by now. Not taken: said as for the first hand over
                    if (reason) {
                        this.no(turn.port ?? port, turn.name, reason);
                        return this.end(turn);
                    }
                    turn.state = "sent";
                    return this.follow(turn);
                } else if (found.kind === "down" && ++trouble < TRIES) {
                    await this.pause();
                    continue;
                }
                const live = await this.confirmed(turn, port, current);
                // The board came back while Orbit was asked: the look that started then says how it stands
                if (!current()) return;
                if (live) this.no(port, turn.name, "failed");
                return this.end(turn);
            }
            trouble = 0;
            const { view } = found;
            after = view.rev;
            if (view.state === "done") {
                // Their yes came a moment after it was answered in the chat
                if (view.over === true && (asking || turn.said === "yes")) return this.askOver(turn, port);
                if (asking) continue;
                await this.answer(turn, port, view, current);
                if (!turn.asked || !current()) return;
                asking = true;
                continue;
            }
            if (view.state === "failed") {
                const live = await this.confirmed(turn, port, current);
                if (!current()) return;
                if (live) {
                    const reason = view.reason && REASONS.has(view.reason) ? view.reason : "failed";
                    const resetsAt = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(view.resetsAt ?? "") ? view.resetsAt : undefined;
                    this.no(port, turn.name, reason, resetsAt);
                }
                return this.end(turn);
            }
            const state =
                view.state === "heard" || view.state === "thinking" || view.state === "working" ? view.state : null;
            if (state && state !== turn.told && (await this.live(turn, port)) && current()) {
                turn.told = state;
                port.send({ t: "turn_state", turn: turn.name, state });
            }
        }
    }

    private async answer(turn: Turn, port: DevicePort, view: BotView, current: () => boolean): Promise<void> {
        const answer = view.answer ?? {};
        if (!(await this.confirmed(turn, port, current)) || !current()) return;
        turn.state = "answered";
        this.counts.add("turn_answered");
        // A question already answered in the chat is not asked on the board
        const stale = !!answer.ask && view.over === true;
        const needsOk = answer.needsOk === true && !stale;
        const title = needsOk ? cleanText(answer.ask?.title, ASK_MAX) : "";
        const tap = needsOk && !answer.ask ? cleanText(answer.tap, ASK_MAX) : "";
        turn.asked = !!title;
        port.send({
            t: "answer",
            turn: turn.name,
            caption: cleanText(answer.caption, CAPTION_MAX),
            more: answer.more === true,
            ...(typeof answer.made === "string" && MADE.has(answer.made) ? { made: answer.made } : {}),
            ...(needsOk ? { needsOk: true } : {}),
            ...(title ? { ask: { title, place: answer.ask?.place === "here" ? "here" : "universe" } } : {}),
            ...(tap ? { tap } : {}),
        });
        // Their yes may have made an app
        if (turn.said === "yes") port.lookAgain();
        if (!view.sound) return;
        const sound = await this.bot!.sound(turn.ticket, view.sound.bytes);
        if (!sound || createHash("sha256").update(sound).digest("hex") !== view.sound.sha256) return;
        if (!current() || !(await this.confirmed(turn, port, current)) || !current()) return;
        const sha256 = view.sound.sha256;
        await port.exclusive(async () => {
            if (!current()) return;
            port.send({ t: "sound", turn: turn.name, bytes: sound.byteLength, sha256, format: "mp3" });
            for (let at = 0; at < sound.byteLength; at += MAX_FRAME_BYTES) {
                // Between frames a stop or a drop is heard
                if (!current() || !(await port.sendSound(sound.subarray(at, at + MAX_FRAME_BYTES)))) return;
            }
            if (current()) port.send({ t: "sound_end", turn: turn.name });
        });
    }
}
