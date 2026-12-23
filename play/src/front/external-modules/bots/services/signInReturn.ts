/**
 * An app's sign-in window comes back with something only the person who started the sign-in may finish, so the window hands
 * it to an open page of ours, which finishes it with the person's own session. Any signed-in page will do (the one that
 * opened the window, another tab, or one reloaded since): Orbit refuses anyone but the person who started it. The window
 * asks who is there and hands it to one page at a time, the one that started a sign-in first; a page that is signed out, or
 * on another account, says so and the next one is asked.
 */
const CHANNEL = "universe-sign-in";

/** What came back: an app's own sign-in (its state and code), or a ready-made app's sign-in held until we say who it is. */
export type SignInReturn = { state: string; code: string } | { sessionUri: string };

const STARTED = "universe-sign-in-started";
/** As long as a sign-in itself lasts. */
const STARTED_FOR_MS = 10 * 60_000;
let startedAt = 0;

/** A page calls this as it starts an app's sign-in, so what comes back is finished here before any other open page. */
export function noteSignInStarted(): void {
    startedAt = Date.now();
    try {
        sessionStorage.setItem(STARTED, String(startedAt));
    } catch {
        // No storage: this page remembers until it is reloaded
    }
}

function startedOne(): boolean {
    let at = startedAt;
    try {
        at = Math.max(at, Number(sessionStorage.getItem(STARTED)) || 0);
    } catch {
        // No storage: what this page remembers
    }
    return Date.now() - at < STARTED_FOR_MS;
}

function forgetStarted(): void {
    startedAt = 0;
    try {
        sessionStorage.removeItem(STARTED);
    } catch {
        // Nothing kept there
    }
}

/** A request given up before anything was sent: what it carried is untouched. */
export const notSent = (message: string): Error => Object.assign(new Error(message), { notSent: true });

/**
 * Whether a failure used nothing, so another open page may still finish the sign-in: nothing was sent, or Orbit found this
 * page signed out (401), or somebody else's sign-in of an app's own (404). A ready-made app's sign-in is used up by a try
 * that reaches it, and a request that may have arrived (a timeout, a lost network) counts as one.
 */
function mayStillFinish(error: unknown, back: SignInReturn): boolean {
    const { status, notSent: untouched } = (error ?? {}) as { status?: unknown; notSent?: unknown };
    return untouched === true || status === 401 || (status === 404 && "state" in back);
}

type FromWindow = {
    type?: unknown;
    id?: unknown;
    page?: unknown;
    state?: unknown;
    code?: unknown;
    sessionUri?: unknown;
};

function returnedBy({ state, code, sessionUri }: FromWindow): SignInReturn | undefined {
    if (typeof sessionUri === "string" && sessionUri) return { sessionUri };
    if (typeof state === "string" && typeof code === "string") return { state, code };
    return undefined;
}

/** Starts answering sign-in windows of this site; the returned function stops. */
export function answerSignInReturns(
    finish: (back: SignInReturn) => Promise<unknown>,
    signedIn: () => boolean
): () => void {
    const page = Math.random().toString(36).slice(2);
    const taken = new Set<string>();

    const hear = (data: unknown, reply: (answer: object) => void): void => {
        const message = data as FromWindow | null;
        if (typeof message?.id !== "string") return;
        const id = message.id;
        if (message.type === "universe-sign-in-waiting") {
            if (signedIn()) reply({ type: "universe-sign-in-here", id, page, started: startedOne() });
            return;
        }
        if (message.type !== "universe-sign-in-return" || message.page !== page || taken.has(id)) return;
        const back = returnedBy(message);
        if (!back) return;
        taken.add(id);
        finish(back).then(
            () => {
                forgetStarted();
                reply({ type: "universe-sign-in-finished", id, page, ok: true, again: false });
            },
            (error) => {
                console.warn("Could not finish the sign-in", error);
                reply({ type: "universe-sign-in-finished", id, page, ok: false, again: mayStillFinish(error, back) });
            }
        );
    };

    const onMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const source = event.source as Window | null;
        hear(event.data, (answer) => source?.postMessage(answer, window.location.origin));
    };
    window.addEventListener("message", onMessage);
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
    if (channel) {
        channel.onmessage = (event: MessageEvent) => hear(event.data, (answer) => channel.postMessage(answer));
        // A window already waiting asks again at once, not at its next try
        channel.postMessage({ type: "universe-sign-in-page-ready" });
    }
    return () => {
        window.removeEventListener("message", onMessage);
        channel?.close();
    };
}
