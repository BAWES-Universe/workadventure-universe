import type { RfbConnection, RfbConstructor, ScreenSocket } from "./novnc";
import { createScreenInput, type ScreenInput } from "./BrickScreenInput";

/**
 * One Brick's screen connection, kept apart from the page so it can be tested. It asks for a ticket for what the person may do now
 * (watch, or input after they took over), opens the screen with it, and when the connection ends it asks again with the ticket that now
 * fits: nothing is cached, because a ticket is worth a minute and the server decides each time. A try that did not go through is asked
 * again after a wait that doubles, a few times, and then every so often for as long as the screen is wanted (the computer may be waking, or the
 * connection down for a while): it is never left stuck on the waiting picture.
 *
 * The screen stays OPEN when the keyboard changes hands: a watching screen takes the keyboard (and gives it back) with a short text message on its own socket,
 * after a fresh ticket for input, so nothing reconnects (a new connection waits for the computer's screen program to answer, about 4 seconds; this takes a moment).
 * When that cannot be done (no socket of the page's own, the screen is not up yet, the bot server says no) it opens the screen again as before.
 *
 * A tab that is hidden shows nothing and costs the bot server a socket and the computer a stream for no one: the connection is closed the
 * moment the tab is hidden, nothing is asked or retried while it stays hidden, and a new ticket and connection are made when it is seen again
 * (build handoff v2, section 4: "Hidden tabs disconnect"). What the screen is wanted to show is kept meanwhile.
 */

export type ScreenMode = "watch" | "input";

/** Whether the page is out of sight, and a way to hear when that changes (it returns what ends the listening). */
export interface Visibility {
    hidden(): boolean;
    onChange(listener: () => void): () => void;
}

/** The page's own visibility: a tab that is switched away from, or a window that is minimised, is hidden. */
export function documentVisibility(doc: Document): Visibility {
    return {
        hidden: () => doc.visibilityState === "hidden",
        onChange(listener) {
            doc.addEventListener("visibilitychange", listener);
            return () => doc.removeEventListener("visibilitychange", listener);
        },
    };
}

export interface ScreenSessionDeps {
    ticket(mode: ScreenMode): Promise<{ ticket: string } | undefined | "failed">;
    socketUrl(ticket: string): string | null;
    load(): Promise<RfbConstructor>;
    /** Opens the screen's socket itself, so the keyboard can change hands on it without reconnecting. Without it the screen connects by address, and every change reconnects. */
    createSocket?(url: string): ScreenSocket & WebSocket;
    /** Without it the page is taken to be always seen. */
    visibility?: Visibility;
    /** For tests. */
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
}

export interface ScreenSession {
    /** What the screen should be showing now: nothing (""), watching, or the person at the keyboard. Changing it reconnects. */
    want(mode: ScreenMode | ""): void;
    /**
     * What the person's fingers and phone keyboard send to the computer: only while the screen is up and the person has the keyboard.
     * While they only watch (or while the keyboard is changing hands, or the screen is down) there is nothing, so nothing can be sent.
     */
    input(): ScreenInput | undefined;
    destroy(): void;
}

export const SCREEN_RETRY_MS = 1000;
export const SCREEN_RETRIES = 6;
/** After the quick tries, how long between slower ones. */
export const SCREEN_SLOW_RETRY_MS = 30_000;

export function createScreenSession(
    deps: ScreenSessionDeps,
    target: HTMLElement,
    onLive: (live: boolean) => void
): ScreenSession {
    const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    let generation = 0;
    let failures = 0;
    let retry: unknown;
    let connection: RfbConnection | undefined;
    // The socket the connection was opened on when the page opened it itself, what it was opened for, what it is for now, and whether it is up
    let socket: (ScreenSocket & WebSocket) | undefined;
    let openedAs: ScreenMode = "watch";
    let current: ScreenMode = "watch";
    let connected = false;
    // Moves with every change of what is wanted: a keyboard change that was waiting for its ticket is dropped when something newer was asked
    let intent = 0;
    let wanted: ScreenMode | "" = "";
    let hidden = deps.visibility?.hidden() ?? false;
    // The tab going out of sight closes the screen; coming back asks for it again with a ticket that fits now
    const stopListening = deps.visibility?.onChange(() => {
        const now = deps.visibility?.hidden() ?? false;
        if (now === hidden) return;
        hidden = now;
        if (hidden) {
            stop();
        } else if (wanted) {
            stop();
            failures = 0;
            void start(wanted);
        }
    });

    function stop() {
        generation += 1;
        if (retry !== undefined) clearTimer(retry);
        retry = undefined;
        const old = connection;
        connection = undefined;
        socket = undefined;
        connected = false;
        onLive(false);
        try {
            old?.disconnect();
        } catch {
            // already gone
        }
    }

    function again(mine: number) {
        if (mine !== generation) return;
        const wait = failures >= SCREEN_RETRIES ? SCREEN_SLOW_RETRY_MS : SCREEN_RETRY_MS * 2 ** failures;
        if (failures < SCREEN_RETRIES) failures += 1;
        retry = setTimer(() => {
            if (mine === generation) void start(wanted as ScreenMode);
        }, wait);
    }

    async function start(mode: ScreenMode) {
        const mine = ++generation;
        try {
            const answer = await deps.ticket(mode);
            if (mine !== generation) return;
            const url = answer && answer !== "failed" ? deps.socketUrl(answer.ticket) : null;
            if (!url) return again(mine);
            const Rfb = await deps.load();
            if (mine !== generation) return;
            const channel = deps.createSocket?.(url);
            const next = new Rfb(target, channel ?? url, { wsProtocols: ["binary"] });
            next.scaleViewport = true;
            next.resizeSession = false;
            // Watching only looks; the keyboard and mouse are the person's after they take over
            next.viewOnly = mode === "watch";
            next.focusOnClick = mode === "input";
            next.background = "transparent";
            const onConnect = () => {
                if (mine !== generation) return;
                failures = 0;
                connected = true;
                onLive(true);
            };
            const onDisconnect = () => {
                next.removeEventListener("connect", onConnect);
                next.removeEventListener("disconnect", onDisconnect);
                if (mine !== generation) return;
                connection = undefined;
                socket = undefined;
                connected = false;
                onLive(false);
                again(mine);
            };
            next.addEventListener("connect", onConnect);
            next.addEventListener("disconnect", onDisconnect);
            connection = next;
            socket = channel;
            openedAs = mode;
            current = mode;
            connected = false;
        } catch (error) {
            console.error(error);
            again(mine);
        }
    }

    /** A message for the bot server, on the screen's own socket (the screen's messages are binary; this is text). False when it cannot be sent. */
    function tell(message: Record<string, unknown>): boolean {
        if (!socket || socket.readyState !== 1) return false;
        try {
            socket.send(JSON.stringify(message));
            return true;
        } catch {
            return false;
        }
    }

    /** The screen could not change hands where it is: it is opened again for what is wanted now. */
    function reopen() {
        stop();
        failures = 0;
        if (wanted && !hidden) void start(wanted);
    }

    /** A watching screen takes the keyboard on the same connection: a ticket for input, then the bot server (and Orbit behind it) says yes or closes the screen, which opens it again. */
    async function takeKeyboard() {
        const mine = intent;
        const open = connection;
        const answer = await deps.ticket("input");
        if (mine !== intent || connection !== open || !open) return;
        if (!answer || answer === "failed" || !tell({ t: "input", ticket: answer.ticket })) return reopen();
        open.viewOnly = false;
        open.focusOnClick = true;
        current = "input";
    }

    /** The keyboard goes back at once: nothing the person types is sent from this page, and the bot server is told so it stops carrying input and says so to Orbit. */
    function giveKeyboardBack() {
        if (!connection) return reopen();
        connection.viewOnly = true;
        connection.focusOnClick = false;
        current = "watch";
        // A screen that was opened for input has no watching to go back to: it ends (the bot server closes it once Orbit is told) and opens again as a watching one
        if (!tell({ t: "watch" }) || openedAs === "input") reopen();
    }

    let inputFor: { connection: RfbConnection; input: ScreenInput } | undefined;
    return {
        input() {
            const open = connection;
            if (!open || !connected || current !== "input" || open.viewOnly || wanted !== "input") return undefined;
            if (inputFor?.connection !== open) inputFor = { connection: open, input: createScreenInput(open, target) };
            return inputFor.input;
        },
        want(mode) {
            if (mode === wanted && (connection || retry !== undefined)) return;
            const before = wanted;
            wanted = mode;
            intent += 1;
            // Already up on the page's own socket: the keyboard changes hands on it
            if (
                mode &&
                !hidden &&
                connection &&
                socket &&
                connected &&
                before &&
                before !== mode &&
                current === before
            ) {
                if (mode === "input" && openedAs === "watch") return void takeKeyboard().catch(() => reopen());
                if (mode === "watch") return giveKeyboardBack();
            }
            stop();
            failures = 0;
            if (mode && !hidden) void start(mode);
        },
        destroy() {
            wanted = "";
            intent += 1;
            stopListening?.();
            stop();
        },
    };
}
