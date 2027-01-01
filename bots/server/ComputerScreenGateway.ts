/**
 * The screen of a Brick's computer, carried by the bot server (build handoff v2, section 4). Orbit decides, this carries: Orbit runs on
 * plain `next start` and cannot hold a WebSocket, so the socket lives here, and every decision is Orbit's.
 *
 *  1. The person's page has a ticket from Orbit (60 seconds, one Brick, watch or input) and connects to `/computer/screen?ticket=...`.
 *  2. Orbit looks again at everything and answers with Agent37's own link for the machine, for this socket only. That link stays here.
 *  3. The two sockets are joined. In WATCH mode every key, pointer and clipboard message the viewer sends is dropped before it is sent
 *     on, so a modified viewer cannot send input; INPUT is only for a person who has taken over.
 *  4. Every few seconds Orbit is asked whether the socket may go on. A no (the job is over, the machine rests, the keyboard was handed
 *     back) or no answer from Orbit closes both sockets. A socket is never kept past the longest time Orbit allows.
 *  5. An INPUT socket also has a deadline of its own, kept here and independent of Orbit: it is closed INPUT_YES_MS after the last
 *     moment a "yes" was asked for (the open, or a check). A check that hangs, or an Orbit that does not answer, can therefore never
 *     leave the person's keyboard open longer than Orbit's own input lease (8 s after a check, 10 s after an open), which is how long a
 *     hand back waits before Brick resumes.
 *
 * 6. One socket can change hands without being opened again (the picture stays, only what the viewer may send changes). The viewer asks with a text
 *     message on the same socket (the screen's own messages are all binary): {"t":"input","ticket":...} to take the keyboard (Orbit looks again at everything,
 *     as for an open), {"t":"watch"} to give it back. When Orbit says the keyboard is no longer the person's, the socket goes back to watching by itself.
 * 7. When an INPUT socket stops carrying the person's input (handed back, closed), the filter is turned to watch FIRST (nothing more is sent on), and then the
 *     bot server PROVES everything already sent has reached the machine's web server: a WebSocket ping goes after the last input on the same connection and its answer
 *     can only come after it was read. Only then is Orbit told this socket is closed (`release`), and the hand back stops waiting for its lease. When the proof does
 *     not come (no answer in time, the machine is not open yet, the connection broke) nothing is told: the lease runs out by itself, as it always did.
 *
 * Nothing the screen shows or the person types is logged or kept here. A machine that is not running has no link, so nothing here ever
 * wakes one.
 */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomBytes, randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

export type ScreenMode = 'watch' | 'input';

/** What the gateway needs of Orbit: the calls of /api/computer/screen. `socket` names an input socket, so Orbit can end its lease when it says it is closed. */
export interface ScreenOrbit {
    open(ticket: string, socket?: string): Promise<{ ok: true; upstream: string; mode: ScreenMode; checkEveryMs: number; maxMs: number } | { ok: false; reason: string }>;
    /** `used`: the person typed, clicked or pointed on this input socket since it was last asked about (what an idle limit counts from). */
    check(ticket: string, socket?: string, used?: boolean): Promise<{ ok: true; mode: ScreenMode } | { ok: false; reason: string }>;
    /** An open watch socket takes the keyboard (the person's input ticket, and the watch ticket the socket was opened with). */
    switch(ticket: string, from: string, socket: string): Promise<{ ok: true } | { ok: false; reason: string }>;
    /** The named input socket sent nothing more, and what it sent has arrived. */
    release(ticket: string, socket: string): Promise<void>;
}

export function screenOrbitFor(admin: { computerScreenCall(step: 'open' | 'check' | 'switch' | 'release', body: Record<string, unknown>): Promise<{ status: number; data: Record<string, unknown> }> }): ScreenOrbit {
    return {
        async switch(ticket, from, socket) {
            const { status, data } = await admin.computerScreenCall('switch', { ticket, from, socket });
            if (status !== 200) throw new Error(`Orbit answered the screen switch with ${status}`);
            return data.ok === true ? { ok: true } : { ok: false, reason: typeof data.reason === 'string' ? data.reason : 'refused' };
        },
        async release(ticket, socket) {
            const { status } = await admin.computerScreenCall('release', { ticket, socket });
            if (status !== 200) throw new Error(`Orbit answered the screen release with ${status}`);
        },
        async open(ticket, socket) {
            const { status, data } = await admin.computerScreenCall('open', { ticket, ...(socket ? { socket } : {}) });
            if (status !== 200) throw new Error(`Orbit answered the screen with ${status}`);
            const mode = data.mode === 'input' ? 'input' : 'watch';
            if (data.ok === true && typeof data.upstream === 'string') {
                return { ok: true, upstream: data.upstream, mode, checkEveryMs: Number(data.checkEveryMs) > 0 ? Number(data.checkEveryMs) : 5000, maxMs: Number(data.maxMs) > 0 ? Number(data.maxMs) : 60 * 60 * 1000 };
            }
            return { ok: false, reason: typeof data.reason === 'string' ? data.reason : 'refused' };
        },
        async check(ticket, socket, used) {
            const { status, data } = await admin.computerScreenCall('check', { ticket, ...(socket ? { socket } : {}), ...(used ? { used: true } : {}) });
            if (status !== 200) throw new Error(`Orbit answered the screen check with ${status}`);
            return data.ok === true ? { ok: true, mode: data.mode === 'input' ? 'input' : 'watch' } : { ok: false, reason: typeof data.reason === 'string' ? data.reason : 'refused' };
        },
    };
}

// ---------- What the viewer may send ----------

/** The longest clipboard text from the viewer that is carried on in input mode. */
const CUT_TEXT_MAX = 1024 * 1024;

export interface InputFilter {
    /** Gives the viewer's next bytes; says what to send on to the machine, and whether the socket must close (a message that is not understood). */
    push(chunk: Buffer): { forward: Buffer[]; close: boolean };
    /**
     * From the next message on, what the viewer may send. A message whose bytes are not all here yet is judged when it is complete.
     * `hold` is for the moment between asking Orbit for the keyboard and its answer: keys and pointer events are kept, not sent, and `takeHeld` gives them (or they are dropped).
     */
    setMode(mode: ScreenMode | 'hold'): void;
    /** What was kept while in `hold`, in order; empties it. */
    takeHeld(): Buffer[];
    /** Marks the end of what was typed for the ask that is out now: what is kept after this is for a later ask (set once, until `takeHeldBeforeCut`). */
    cut(): void;
    /** Drops what was kept after the mark (the ask it was typed for was replaced by a later one). */
    dropAfterCut(): void;
    /** What was kept up to the mark (all of it when there is none), in order; what was kept after the mark stays kept. */
    takeHeldBeforeCut(): Buffer[];
    /** Drops what was kept up to the mark without it counting as sent (a refused ask): what was kept after the mark stays kept. */
    discardHeldBeforeCut(): void;
    /** The gateway let go of the buttons on the machine itself (a hand back): the last sent state is none, whatever the viewer's last pointer event said. */
    releasedButtons(): void;
}

/**
 * The most key and pointer messages kept while Orbit is asked for the keyboard (a few seconds of typing and mouse moves). Past it only a
 * message that lets go (a key up, a pointer event that changes the buttons) is kept, so nothing the person pressed stays pressed on the
 * machine; the rest is dropped. A flood past HOLD_HARD ends the socket.
 */
const HOLD_MAX = 512;
const HOLD_HARD = 1024;

/**
 * Whether a whole message the filter handed on is one that is only ever sent on while the keyboard is the person's: a key (4, and the QEMU form 255), a pointer event (5),
 * clipboard text (6) or a size change (251). The filter hands on whole messages, so the shape tells them from the handshake (which starts with "RFB ", or is one byte).
 */
export function isInputMessage(part: Buffer): boolean {
    return (
        (part[0] === 4 && part.length === 8) ||
        (part[0] === 5 && part.length === 6) ||
        (part[0] === 255 && part.length === 12) ||
        (part[0] === 6 && part.length >= 8 && part.length === 8 + Math.abs(part.readInt32BE(4))) ||
        (part[0] === 251 && part.length >= 8 && part.length === 8 + 16 * part[6])
    );
}

/** Encodings that change the size or form of what the viewer sends. They are asked for by the viewer and would have to be understood here. */
const FRAMING_ENCODINGS = new Set([-316, -257]);

/** A SetEncodings message without the encodings in FRAMING_ENCODINGS (and with its count made right). */
function withoutFramingEncodings(message: Buffer): Buffer {
    const count = message.readUInt16BE(2);
    const kept: number[] = [];
    for (let i = 0; i < count; i++) {
        const encoding = message.readInt32BE(4 + 4 * i);
        if (!FRAMING_ENCODINGS.has(encoding)) kept.push(encoding);
    }
    if (kept.length === count) return message;
    const out = Buffer.alloc(4 + 4 * kept.length);
    out[0] = 2;
    out.writeUInt16BE(kept.length, 2);
    kept.forEach((encoding, i) => out.writeInt32BE(encoding, 4 + 4 * i));
    return out;
}

/**
 * Reads the viewer's side of the screen protocol (RFB) so it can be filtered. After the handshake (version, the security choice, the
 * client's hello) every message is one of a few kinds with a known size. Watch mode drops key events (4, and the QEMU form, 255), pointer
 * events (5), clipboard text (6) and size changes (251), and sends the rest on (pixel format, encodings, update requests). A message of a kind not listed here is not understood:
 * the socket closes rather than carrying what cannot be checked.
 */
export function createInputFilter(initial: ScreenMode): InputFilter {
    let mode: ScreenMode | 'hold' = initial;
    let held: Buffer[] = [];
    // The buttons of the last pointer event that was kept while holding (a later one that changes them must be kept, whatever the limit)
    let heldButtons = 0;
    // The buttons of the last pointer event that went on to the machine (what a held one is compared with when nothing is kept before it)
    let sentButtons = 0;
    // Where what was kept for the ask that is out ends (-1: nothing was asked after it)
    let cutAt = -1;
    // Whether a pointer event came after the cut yet: the first one is also compared with the released state (the stretch before the cut is handed back, with its
    // buttons let go, before the next ask is answered), so a press typed for the next ask is never taken for a move of the button the earlier one left down
    let pointerAfterCut = false;
    let buffer = Buffer.alloc(0);
    // version (12 bytes), then the security type the viewer picks (1 byte, none only), then the hello (1 byte), then messages
    let phase: 'version' | 'security' | 'hello' | 'messages' = 'version';

    return {
        setMode(next) {
            if (next === 'hold' && mode !== 'hold') {
                // What was kept for the next ask still holds its own button state; the last sent state is the baseline only when nothing is kept
                heldButtons = sentButtons;
                for (const part of held) if (part[0] === 5) heldButtons = part[1];
            }
            mode = next;
        },
        // What is dropped here never reached the machine: the buttons go back to what it was last sent
        takeHeld() {
            pointerAfterCut = false;
            const out = held;
            held = [];
            heldButtons = sentButtons;
            cutAt = -1;
            return out;
        },
        cut() {
            if (cutAt < 0) {
                cutAt = held.length;
                pointerAfterCut = false;
            }
        },
        dropAfterCut() {
            if (cutAt < 0) return;
            pointerAfterCut = false;
            held = held.slice(0, cutAt);
            // The buttons are those of the last pointer event that is still kept, or else the last one sent (what was dropped must not leave its state behind)
            heldButtons = sentButtons;
            for (const part of held) if (part[0] === 5) heldButtons = part[1];
        },
        discardHeldBeforeCut() {
            pointerAfterCut = false;
            held = cutAt < 0 ? [] : held.slice(cutAt);
            cutAt = -1;
            // Nothing of it reached the machine: the buttons are the last sent, then those of what is still kept
            heldButtons = sentButtons;
            for (const part of held) if (part[0] === 5) heldButtons = part[1];
        },
        releasedButtons() {
            sentButtons = 0;
            // Only the baseline of what is kept next changes; what is kept now still holds its own state
            heldButtons = sentButtons;
            for (const part of held) if (part[0] === 5) heldButtons = part[1];
        },
        takeHeldBeforeCut() {
            pointerAfterCut = false;
            const out = cutAt < 0 ? held : held.slice(0, cutAt);
            held = cutAt < 0 ? [] : held.slice(cutAt);
            cutAt = -1;
            // These are sent on: the machine's buttons are theirs now, and what is still kept is compared from there
            for (const part of out) if (part[0] === 5) sentButtons = part[1];
            heldButtons = sentButtons;
            for (const part of held) if (part[0] === 5) heldButtons = part[1];
            return out;
        },
        push(chunk) {
            buffer = Buffer.concat([buffer, chunk]);
            const forward: Buffer[] = [];
            for (;;) {
                if (phase === 'version') {
                    if (buffer.length < 12) break;
                    const hello = buffer.subarray(0, 12).toString('ascii');
                    if (!/^RFB 003\.00[3-8]\n$/.test(hello)) return { forward, close: true };
                    forward.push(Buffer.from(buffer.subarray(0, 12)));
                    buffer = buffer.subarray(12);
                    // Version 3.3 has no choice of security: the machine decides
                    phase = hello === 'RFB 003.003\n' ? 'hello' : 'security';
                } else if (phase === 'security') {
                    if (buffer.length < 1) break;
                    // The machine offers "none" only; a viewer that picks anything else is not talking to it
                    if (buffer[0] !== 1) return { forward, close: true };
                    forward.push(Buffer.from(buffer.subarray(0, 1)));
                    buffer = buffer.subarray(1);
                    phase = 'hello';
                } else if (phase === 'hello') {
                    if (buffer.length < 1) break;
                    forward.push(Buffer.from(buffer.subarray(0, 1)));
                    buffer = buffer.subarray(1);
                    phase = 'messages';
                } else {
                    if (buffer.length < 1) break;
                    const type = buffer[0];
                    let size: number;
                    if (type === 0) size = 20;
                    else if (type === 2) {
                        if (buffer.length < 4) break;
                        size = 4 + 4 * buffer.readUInt16BE(2);
                    } else if (type === 3) size = 10;
                    else if (type === 4) size = 8;
                    else if (type === 5) size = 6;
                    // Extensions the viewer uses when the machine offers them: continuous updates (150), fence (248, up to 64 bytes
                    // of text), a change of the screen's size (251), and the QEMU key event (255, subtype 0)
                    else if (type === 150) size = 10;
                    else if (type === 248) {
                        if (buffer.length < 9) break;
                        size = 9 + buffer[8];
                    } else if (type === 251) {
                        if (buffer.length < 8) break;
                        size = 8 + 16 * buffer[6];
                    } else if (type === 255) {
                        if (buffer.length < 2) break;
                        if (buffer[1] !== 0) return { forward, close: true };
                        size = 12;
                    } else if (type === 6) {
                        if (buffer.length < 8) break;
                        // A negative length is the extended clipboard form: its size is the length without the sign
                        const length = Math.abs(buffer.readInt32BE(4));
                        if (length > CUT_TEXT_MAX) return { forward, close: true };
                        size = 8 + length;
                    } else return { forward, close: true };
                    if (buffer.length < size) break;
                    let message = buffer.subarray(0, size);
                    buffer = buffer.subarray(size);
                    // The filter measures the viewer's messages by the plain forms. An encoding that makes the viewer send them longer or
                    // differently (ExtendedMouseButtons, QEMU pointer motion) is never passed on, so the machine never turns it on
                    if (type === 2) message = withoutFramingEncodings(message);
                    // Watch: nothing the viewer types, moves, pastes or resizes is sent on (keys 4 and 255, pointer 5, clipboard 6, size 251)
                    // A kept message is a copy of its own size: a view would hold the whole chunk it came out of in memory until it was sent
                    if (mode === 'input' || (type !== 4 && type !== 5 && type !== 6 && type !== 251 && type !== 255)) {
                        if (type === 5) sentButtons = message[1];
                        forward.push(Buffer.from(message));
                    }
                    // Hold: keys and pointer events wait for Orbit's answer (clipboard and size changes are never kept)
                    else if (mode === 'hold' && (type === 4 || type === 5 || type === 255)) {
                        // A key down (4: byte 1; QEMU form 255: the flag in bytes 2 and 3) or a pointer move with the same buttons is what may be dropped past the limit
                        const firstAfterCut = type === 5 && cutAt >= 0 && !pointerAfterCut;
                        const letsGo = type === 5 ? message[1] !== heldButtons || (firstAfterCut && message[1] !== 0) : type === 4 ? message[1] === 0 : message.readUInt16BE(2) === 0;
                        if (type === 5 && cutAt >= 0) pointerAfterCut = true;
                        if (type === 5) {
                            if (held.length < HOLD_MAX || letsGo) heldButtons = message[1];
                        }
                        if (held.length >= HOLD_HARD) return { forward, close: true };
                        if (held.length < HOLD_MAX || letsGo) held.push(Buffer.from(message));
                    }
                }
            }
            // The same for what waits for the rest of its message: only those bytes are kept, never the large chunk they arrived in
            buffer = Buffer.from(buffer);
            return { forward, close: false };
        },
    };
}

/**
 * Where the machine's screen socket is, from Agent37's link for its screen port. UNPROVEN until the first real machine: the link is
 * taken to serve the web screen's socket at /websockify with the same query (which carries its token), as the screen's own page does.
 */
export function upstreamSocketUrl(link: string): string | null {
    try {
        const url = new URL(link);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        url.pathname = '/websockify';
        url.hash = '';
        return url.toString();
    } catch {
        return null;
    }
}

// ---------- The gateway ----------

export const SCREEN_PATH = '/computer/screen';
/**
 * How long an input socket may stay open after the last "yes" was ASKED FOR (not when it came back: Orbit grants its lease when it
 * handles the ask). Shorter than Orbit's input lease (8 s after a check, 10 s after an open, in Orbit's lib/computer-control.ts), so a
 * hand back that waits out that lease finds every input socket already closed here.
 */
export const INPUT_YES_MS = 7000;
/** Held back on the way from the machine when the viewer is slower than it: past this the socket is closed instead of piling up. */
const BACKLOG_MAX = 16 * 1024 * 1024;
/** The most a viewer may have waiting to be sent to the machine (before it is open, or while it takes it in): what the viewer sends is small. */
const INPUT_BACKLOG_MAX = 2 * 1024 * 1024;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

/** How often an input socket is asked about (a hand back is seen within about this long). */
export const INPUT_CHECK_MS = 500;
/** How long to wait for the machine's web server to answer the ping that proves what was sent has arrived. */
export const BARRIER_MS = 1500;

export interface ScreenGatewayOptions {
    orbit: ScreenOrbit;
    /** For tests: how often an input socket is asked about. */
    inputCheckMs?: number;
    /** For tests: how long the proof that what was sent has arrived may take. */
    barrierMs?: number;
    /** For tests: how the machine's socket is opened. */
    connect?: (url: string) => WebSocket;
    /** For tests: how long an input socket stays open after the last "yes" was asked for. */
    inputYesMs?: number;
    log?: Pick<Console, 'warn' | 'error'>;
}

export interface ScreenGateway {
    /** Hand every `upgrade` of the bot server's HTTP server to this: it takes the ones for the screen and leaves the rest. Returns whether it took it. */
    handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
    /** Closes every socket (the server is stopping). */
    close(): void;
    open(): number;
}

export function createScreenGateway(options: ScreenGatewayOptions): ScreenGateway {
    const log = options.log ?? console;
    const connect = options.connect ?? ((url: string) => new WebSocket(url, 'binary', { handshakeTimeout: 15_000, maxPayload: 32 * 1024 * 1024 }));
    const inputYesMs = options.inputYesMs ?? INPUT_YES_MS;
    const inputCheckMs = options.inputCheckMs ?? INPUT_CHECK_MS;
    const barrierMs = options.barrierMs ?? BARRIER_MS;
    const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024, handleProtocols: (protocols) => (protocols.has('binary') ? 'binary' : false) });
    const sockets = new Set<WebSocket>();

    const refuse = (socket: Duplex, status: number, text: string) => {
        socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        socket.destroy();
    };

    const carry = (viewer: WebSocket, ticket: string, opened: Extract<Awaited<ReturnType<ScreenOrbit['open']>>, { ok: true }>, askedAt: number, base: string) => {
        const upstreamUrl = upstreamSocketUrl(opened.upstream);
        if (!upstreamUrl) {
            viewer.close(1011, 'The screen is not available');
            // Nothing below is attached to it, so nothing else would take it out of the count
            sockets.delete(viewer);
            return;
        }
        const machine = connect(upstreamUrl);
        const filter = createInputFilter(opened.mode);
        // What this socket may do now. It is opened as `opened.mode`; a watch socket may take the keyboard and give it back without being opened again.
        let mode: ScreenMode = opened.mode;
        // The ticket a watch socket was opened with (it keeps being checked with it while watching), and the one its input is under (while it has input)
        const watchTicket = opened.mode === 'watch' ? ticket : null;
        let inputTicket = opened.mode === 'input' ? ticket : null;
        // Each stretch of input has a name of its own: Orbit keeps one lease per name and ends it when that name says it is closed
        let phase = 0;
        let grantId: string | null = opened.mode === 'input' ? `${base}-0` : null;
        // The stretch of input Orbit has not been told is over (cleared by whichever tells it first: the proof in `demote`, or the machine's clean close)
        let unreleased: { ticket: string; id: string } | null = opened.mode === 'input' ? { ticket, id: `${base}-0` } : null;
        const tellClosed = (): void => {
            const held = unreleased;
            if (!held) return;
            unreleased = null;
            options.orbit.release(held.ticket, held.id).catch((error: unknown) => log.warn('[ComputerScreen] Could not tell Orbit an input socket is closed:', error instanceof Error ? error.message : 'unknown'));
        };
        let over = false;
        // This gateway sent the machine its Close frame (the machine's socket was open when it did). `over` alone is not that: it is also set when the machine had begun the close first
        let beganClose = false;
        // The ping sent just before the gateway's Close, and whether the machine answered it. A pong that comes before the machine's own Close proves it read everything sent before the
        // ping; a machine that had begun the close first (its Close crossing ours on the wire) sends no pong after its Close, so a close code alone is never the proof (CodeRabbit on #2209)
        let endToken: Buffer | null = null;
        let endPonged = false;
        // The machine's connection closed through a close handshake this gateway began, after its last input and a pong for it: it read everything sent before (kept for a stretch that was being proved closed at that moment)
        let cleanClose = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let limit: ReturnType<typeof setTimeout> | null = null;
        let yesDeadline: ReturnType<typeof setTimeout> | null = null;
        let checking: Promise<void> | null = null;
        let checkingKey = '';
        let changing = false;
        // Counts every change of hands (a take over started, a hand back): a check that was asked before one is not about what the socket is now
        let shifts = 0;
        // The last thing the viewer asked while a switch was out (the latest ask wins): done once the switch settles
        let pending: { t: 'watch' } | { t: 'input'; ticket: string } | null = null;
        const end = (code: number, why: string) => {
            if (over) return;
            over = true;
            // Nothing the viewer still sends goes on from here, and a lease that was not released stays for Orbit to run out (or for the machine's clean close below to end)
            filter.setMode('watch');
            // A key or button still pressed (the person closed the page while holding Ctrl, a mouse button...) is let go on the machine before its connection closes, so it cannot stay down there
            try {
                releaseAllPressed();
            } catch {
                /* nothing was pressed, or the machine is gone */
            }
            if (timer) clearTimeout(timer);
            if (limit) clearTimeout(limit);
            if (yesDeadline) clearTimeout(yesDeadline);
            if (machine.readyState === WebSocket.OPEN) {
                try {
                    endToken = randomBytes(8);
                    machine.ping(endToken, undefined, () => undefined);
                } catch {
                    endToken = null;
                }
            }
            for (const socket of [viewer, machine]) {
                try {
                    if (socket === machine && socket.readyState === WebSocket.OPEN) beganClose = true;
                    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close(code, why);
                    // A socket that does not close in a moment is cut
                    setTimeout(() => socket.terminate(), 2000).unref();
                } catch {
                    /* already gone */
                }
            }
            sockets.delete(viewer);
        };

        // The viewer may not send before the machine is open: what it sends first waits, in order
        const waiting: Buffer[] = [];
        let waitingBytes = 0;
        // A message that is only ever sent on while the keyboard is the person's, from before the machine was open (see isInputMessage)
        const dropQueuedInput = () => {
            // Compacted in place, in order, without spreading the queue into arguments (a long queue would throw a RangeError)
            let kept = 0;
            let bytes = 0;
            for (const part of waiting) {
                if (isInputMessage(part)) continue;
                waiting[kept++] = part;
                bytes += part.length;
            }
            waiting.length = kept;
            waitingBytes = bytes;
        };
        // What the machine was last sent as pressed (keys by their code, and the pointer's buttons and place): a hand back lets all of it go, so nothing stays down while the screen goes on watching
        const keysDown = new Map<string, Buffer>();
        let pointerDown: Buffer | null = null;
        // A key or a pointer of the person's went on to the machine since Orbit was last asked: that it happened is all that is told, never what
        let used = false;
        const noteSent = (part: Buffer) => {
            if (part[0] !== 251 && part[0] !== 6 && isInputMessage(part)) used = true;
            if (part[0] === 4 && part.length === 8) {
                if (part[1] !== 0) keysDown.set(part.subarray(4, 8).toString('hex'), Buffer.from(part));
                else keysDown.delete(part.subarray(4, 8).toString('hex'));
            } else if (part[0] === 255 && part.length === 12) {
                if (part.readUInt16BE(2) !== 0) keysDown.set(`q${part.subarray(4, 12).toString('hex')}`, Buffer.from(part));
                else keysDown.delete(`q${part.subarray(4, 12).toString('hex')}`);
            } else if (part[0] === 5 && part.length === 6) pointerDown = part[1] !== 0 ? Buffer.from(part) : null;
        };
        /** Lets go of every key and button the machine was sent as pressed (in the machine's own order, before the proof that it was read). */
        const releaseAllPressed = () => {
            const lifted: Buffer[] = [];
            for (const part of keysDown.values()) {
                const up = Buffer.from(part);
                if (up[0] === 4) up[1] = 0;
                else up.writeUInt16BE(0, 2);
                lifted.push(up);
            }
            keysDown.clear();
            if (pointerDown) lifted.push(Buffer.from([5, 0, pointerDown[2], pointerDown[3], pointerDown[4], pointerDown[5]]));
            pointerDown = null;
            // The machine's buttons are none now: the filter's baseline for the next take over is that, not the viewer's last pointer event
            filter.releasedButtons();
            if (machine.readyState === WebSocket.OPEN) for (const up of lifted) machine.send(up);
        };
        /** Sends on to the machine, or keeps it in order until the machine is open. False when there is too much waiting (the socket is ended). */
        const sendToMachine = (part: Buffer): boolean => {
            if (machine.readyState === WebSocket.OPEN) {
                if (machine.bufferedAmount + part.length > INPUT_BACKLOG_MAX) return (end(1013, 'Too much at once'), false);
                machine.send(part);
                noteSent(part);
            } else {
                waitingBytes += part.length;
                if (waitingBytes > INPUT_BACKLOG_MAX) return (end(1013, 'Too much at once'), false);
                waiting.push(part);
            }
            return true;
        };
        machine.on('open', () => {
            // Input that waited for the machine is sent only if the keyboard is still the person's: after a hand back it must never arrive late
            if (mode !== 'input') dropQueuedInput();
            waitingBytes = 0;
            for (const bytes of waiting.splice(0)) {
                machine.send(bytes);
                noteSent(bytes);
            }
        });

        /**
         * Whether everything this socket sent to the machine has reached the machine's web server: a ping goes after the last message on the same connection, and its
         * answer can only come after the server read what was sent before it. False when the machine is not open, the answer does not come in time, or anything fails:
         * nothing is then told to Orbit, and the lease runs out as it always did.
         */
        const provedArrived = (): Promise<boolean> =>
            new Promise((resolve) => {
                if (machine.readyState !== WebSocket.OPEN || waiting.length > 0) return resolve(false);
                const token = randomBytes(8);
                let done = false;
                const finish = (ok: boolean) => {
                    if (done) return;
                    done = true;
                    clearTimeout(give);
                    machine.off('pong', onPong);
                    resolve(ok);
                };
                const onPong = (data: Buffer) => {
                    if (Buffer.from(data).equals(token)) finish(true);
                };
                const give = setTimeout(() => finish(false), barrierMs);
                machine.on('pong', onPong);
                try {
                    machine.ping(token, undefined, (error?: Error) => {
                        if (error) finish(false);
                    });
                } catch {
                    finish(false);
                }
            });

        /**
         * The keyboard is no longer the person's (handed back, or the socket is going): input is turned off FIRST, in this one step, so nothing the viewer sends after it goes on;
         * then what was already sent is proved to have arrived, and only then Orbit is told this stretch of input is over. A watch socket carries on watching; an input socket
         * opened as one has nothing left to do and ends.
         */
        let demoting: Promise<void> | null = null;
        const demote = (): Promise<void> => {
            if (mode !== 'input' || over) return demoting ?? Promise.resolve();
            mode = 'watch';
            shifts += 1;
            filter.setMode('watch');
            // What waited for the machine to open is not sent now (and then the proof below can only hold for what was sent)
            dropQueuedInput();
            // Whatever is still pressed on the machine is let go now: the viewer's own releases from here on are not sent on
            releaseAllPressed();
            grantId = null;
            inputTicket = null;
            // THIS stretch is the one that is closed below, whatever stretch a later take over opens meanwhile
            const held = unreleased;
            unreleased = null;
            if (yesDeadline) clearTimeout(yesDeadline);
            yesDeadline = null;
            const run = (async () => {
                // A check that is out was asked while this was input: its yes must not be written after the release below
                await Promise.race([checking ?? Promise.resolve(), sleep(barrierMs)]);
                // Proved by the ping, or because the machine closed cleanly while this waited (it read everything sent before it)
                if ((await provedArrived()) || cleanClose) {
                    if (held) options.orbit.release(held.ticket, held.id).catch((error: unknown) => log.warn('[ComputerScreen] Could not tell Orbit an input socket is closed:', error instanceof Error ? error.message : 'unknown'));
                } else if (held && !unreleased) {
                    // Not proved: the stretch stays open for the machine's clean close to end, or for its lease to run out
                    unreleased = held;
                }
                if (!watchTicket) end(1000, 'The keyboard was handed back');
                else schedule(everyFor('watch'));
            })().finally(() => {
                demoting = null;
            });
            demoting = run;
            return run;
        };

        viewer.on('message', (data: RawData, isBinary: boolean) => {
            if (over) return;
            if (!isBinary) {
                // The screen's own messages are all binary: a text message is for this gateway
                control(Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as Buffer).toString('utf8'));
                return;
            }
            const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
            const result = filter.push(bytes);
            for (const part of result.forward) if (!sendToMachine(part)) return;
            if (result.close) end(1008, 'Not allowed');
        });

        /** A watch socket takes the keyboard: Orbit looks at everything again, and only its yes turns input on. */
        const takeKeyboard = async (given: string) => {
            if (over || mode === 'input' || changing || !watchTicket) return;
            changing = true;
            shifts += 1;
            // The page has the keyboard on from now: what the person types is kept from this moment, also while a hand back is still proving what it sent
            // Until Orbit answers it is kept, not sent; it goes on with the yes and is dropped with a no
            filter.setMode('hold');
            // A hand back that is still proving what was sent finishes first: a new stretch never starts under it
            if (demoting) await demoting.catch(() => undefined);
            if (over) {
                filter.takeHeld();
                changing = false;
                return;
            }
            const id = `${base}-${++phase}`;
            const asked = Date.now();
            try {
                const answer = await options.orbit.switch(given, watchTicket, id);
                if (over) {
                    // The socket ended while Orbit was asked: nothing was ever sent on, so what Orbit granted is told closed at once
                    filter.takeHeld();
                    if (answer.ok) await options.orbit.release(given, id).catch(() => undefined);
                    return;
                }
                if (!answer.ok) {
                    // The viewer has asked for something else since (the last ask wins): this refusal is for an ask it replaced, so the screen stays and the newer ask goes on below,
                    // with only what was typed for it kept
                    if (pending) {
                        filter.discardHeldBeforeCut();
                        return;
                    }
                    filter.takeHeld();
                    return end(1008, 'The keyboard is not yours now');
                }
                // Orbit's yes came after the time an input stretch may wait for it: nothing is sent, and what Orbit granted is told closed
                if (Date.now() >= asked + inputYesMs) {
                    filter.takeHeld();
                    await options.orbit.release(given, id).catch(() => undefined);
                    return end(1011, 'The keyboard was not confirmed in time');
                }
                mode = 'input';
                inputTicket = given;
                grantId = id;
                unreleased = { ticket: given, id };
                filter.setMode('input');
                // What was typed while Orbit was asked goes on first, in order
                // (only what was typed before the viewer's later ask, if there was one: the rest is for that ask and waits for its own yes)
                for (const part of filter.takeHeldBeforeCut()) sendToMachine(part);
                grantedAt(asked);
                // The first check of this stretch counts from when the switch was asked for, as an opened input socket's does: a yes that took most of the time
                // an input stretch may wait must still be confirmed before the deadline that began with the ask
                schedule(Math.max(0, asked + everyFor('input') - Date.now()));
            } catch {
                filter.takeHeld();
                end(1011, 'The keyboard could not be taken');
            } finally {
                changing = false;
                // The viewer asked for something else while the switch was out (the last ask wins): the stretch just granted is handed back first, then the new ask is taken
                const next = pending;
                pending = null;
                if (next && !over) {
                    // What was typed after a "watch" is not kept: the person's page was not sending then
                    if (next.t === 'watch') {
                        filter.takeHeld();
                        filter.setMode('watch');
                    }
                    // The stretch just granted is handed back (input off in that one step); a new ask goes on at once and waits for the proof itself, keeping what is typed meanwhile
                    void demote();
                    if (next.t === 'input') void takeKeyboard(next.ticket);
                }
            }
        };

        // A new ask while the switch is out: what was typed for an ask it replaces is dropped (Orbit never approved that one), and what comes after is for the new one
        const supersede = () => {
            if (pending) filter.dropAfterCut();
            else filter.cut();
        };
        const control = (text: string) => {
            if (text.length > 2000) return end(1008, 'Not allowed');
            let message: { t?: unknown; ticket?: unknown } | null = null;
            try {
                message = JSON.parse(text) as { t?: unknown; ticket?: unknown };
            } catch {
                return end(1008, 'Not allowed');
            }
            if (message?.t === 'input' && typeof message.ticket === 'string' && message.ticket.length > 0 && message.ticket.length <= 1000) {
                if (changing) (supersede(), (pending = { t: 'input', ticket: message.ticket }));
                else void takeKeyboard(message.ticket);
            } else if (message?.t === 'watch') {
                if (changing) (supersede(), (pending = { t: 'watch' }));
                else void demote();
            }
            else end(1008, 'Not allowed');
        };

        machine.on('message', (data: RawData) => {
            if (over || viewer.readyState !== WebSocket.OPEN) return;
            if (viewer.bufferedAmount > BACKLOG_MAX) {
                end(1013, 'Too slow');
                return;
            }
            viewer.send(data, { binary: true });
        });
        viewer.on('close', () => end(1000, 'Closed'));
        machine.on('pong', (data: Buffer) => {
            if (endToken && Buffer.from(data).equals(endToken)) endPonged = true;
        });
        machine.on('close', (code: number) => {
            // Only a close THIS gateway began is proof: it sent its Close after the last input on the same connection, so the machine read everything before it. A close the
            // machine began proves nothing (its Close frame can pass input still on the way, and a machine that has sent Close need not read it): the stretch stays open for
            // the ping's proof, or for its lease to run out. A cut connection proves nothing either. Our Close went after the last input AND after a ping the machine answered
            // before it closed: only then did it read everything (a Close of its own that crossed ours brings no pong)
            if (beganClose && endPonged && code !== 1006) {
                cleanClose = true;
                tellClosed();
            }
            end(1000, 'The computer closed the screen');
        });
        viewer.on('error', () => end(1011, 'Error'));
        machine.on('error', () => end(1011, 'The screen could not be reached'));

        // An input socket's own deadline, counted from when the last yes was asked for and moved only by a yes. It does not wait for Orbit:
        // a check that never comes back leaves it running, and it closes the socket.
        const grantedAt = (askedFor: number) => {
            if (mode !== 'input' || over) return;
            if (yesDeadline) clearTimeout(yesDeadline);
            yesDeadline = setTimeout(() => end(1011, 'The screen was not confirmed in time'), Math.max(0, askedFor + inputYesMs - Date.now()));
        };
        grantedAt(askedAt);

        // Orbit is asked every few seconds; no answer from it is a no (a screen is never left open on a state nobody can vouch for).
        // An input socket is asked often (the hand back is seen within a moment) and always often enough to be confirmed before its own deadline, whatever interval Orbit
        // names: 60% of the deadline leaves the rest (2.8 s of 7) for the round trip of a check.
        function everyFor(forMode: ScreenMode): number {
            return forMode === 'input' ? Math.max(250, Math.min(opened.checkEveryMs, Math.round(inputYesMs * 0.6), inputCheckMs)) : Math.max(1000, opened.checkEveryMs);
        }
        function schedule(ms: number) {
            if (over) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(ask, ms);
        }
        function ask() {
            if (over) return;
            const sentMode = mode;
            const held = sentMode === 'input' ? inputTicket : watchTicket;
            const id = sentMode === 'input' ? grantId : null;
            // A check that is still out is for its own stretch: it holds up the next check of that stretch, never the first check of a new one
            const key = `${sentMode}:${id ?? ''}`;
            if (checking && checkingKey === key) return schedule(everyFor(mode));
            const shiftsThen = shifts;
            const busyThen = changing || !!demoting;
            if (!held) return;
            const asked = Date.now();
            checkingKey = key;
            const usedSince = sentMode === 'input' && used;
            used = false;
            const mine: Promise<void> = (checking = options.orbit
                .check(held, id ?? undefined, ...(usedSince ? [true] : []))
                .then((answer) => {
                    // What this was asked about is over (it was handed back, or the keyboard was taken, while Orbit was asked): its answer is not for what the socket is now
                    if (over || mode !== sentMode || grantId !== id || shifts !== shiftsThen) return;
                    if (sentMode === 'input') {
                        if (answer.ok && answer.mode === 'input') return grantedAt(asked);
                        // The keyboard is no longer the person's (`not_taken_over`): a watch socket goes back to watching, at once; any other no closes it
                        if ('reason' in answer && answer.reason === 'not_taken_over' && watchTicket) return void demote();
                        return end(1008, 'The screen is closed');
                    }
                    // While the keyboard changes hands (asked then, or answered then) a mode other than watch can be Orbit having seen the change first: only a no closes it
                    if (!answer.ok || (answer.mode !== 'watch' && !(busyThen || changing || demoting))) end(1008, 'The screen is closed');
                })
                .catch(() => {
                    // A late failure of a check that was asked about an earlier stretch is not for the one now
                    if (!over && mode === sentMode && grantId === id && shifts === shiftsThen) end(1011, 'The screen could not be checked');
                })
                .finally(() => {
                    // Only the check that is the latest one is cleared, and only it asks again (for the stretch it was asked for): an older one finishing never moves a newer stretch's schedule
                    const latest = checking === mine;
                    if (latest) checking = null;
                    if (latest && !over && mode === sentMode && grantId === id) schedule(everyFor(mode));
                }));
        }
        // The first ask of an input socket counts from when the open was asked for, not from when Orbit answered it: an open that took
        // a few seconds must still be confirmed before the deadline that began with it.
        schedule(opened.mode === 'input' ? Math.max(0, askedAt + everyFor('input') - Date.now()) : everyFor('watch'));
        limit = setTimeout(() => end(1000, 'The screen was open too long'), Math.max(1000, opened.maxMs));
    };

    return {
        handleUpgrade(request, socket, head) {
            let url: URL;
            try {
                url = new URL(request.url ?? '/', 'http://screen.invalid');
            } catch {
                // An address that cannot be read is nobody's screen
                return false;
            }
            if (url.pathname !== SCREEN_PATH) return false;
            const ticket = url.searchParams.get('ticket') ?? '';
            if (!ticket || ticket.length > 1000) {
                refuse(socket, 400, 'Bad Request');
                return true;
            }
            // While Orbit is asked, nobody listens for this socket's errors (Node drops its own on 'upgrade', and ws adds its own only once it takes
            // the socket): a reset in that gap would be an unhandled error and bring the bot server down
            const ignore = () => undefined;
            socket.on('error', ignore);
            // Orbit's lease for this ticket starts when it handles the ask, so the input deadline counts from here, not from the answer
            const askedAt = Date.now();
            const base = randomUUID();
            options.orbit
                .open(ticket, `${base}-0`)
                .then((opened) => {
                    if (!opened.ok) {
                        const resting = 'reason' in opened && opened.reason === 'resting';
                        refuse(socket, resting ? 409 : 403, resting ? 'Conflict' : 'Forbidden');
                        return;
                    }
                    wss.handleUpgrade(request, socket, head, (viewer) => {
                        socket.off('error', ignore);
                        sockets.add(viewer);
                        carry(viewer, ticket, opened, askedAt, base);
                    });
                })
                .catch((error: unknown) => {
                    log.warn('[ComputerScreen] Could not open a screen:', error instanceof Error ? error.message : 'unknown');
                    refuse(socket, 503, 'Service Unavailable');
                });
            return true;
        },
        close() {
            for (const socket of sockets) socket.close(1001, 'Going away');
            sockets.clear();
        },
        open: () => sockets.size,
    };
}
