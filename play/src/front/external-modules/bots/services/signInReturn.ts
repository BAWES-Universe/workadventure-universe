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

/**
 * What this browser started and for which account, shared by its pages: nothing else is finished here. A ready-made app's
 * has no state, so the account is what ties it to the person who started it.
 */
const BEGUN = "universe-sign-in-begun:";
type Begun = { at: number; state?: string; by: string };
let begunByThisPage: Begun[] = [];

const fresh = (one: Begun | null): one is Begun => !!one && Date.now() - one.at < STARTED_FOR_MS;

/** Each start is kept under its own key, so two pages starting at once never write over each other. Old ones are removed. */
function keptStarts(): Begun[] {
    const found: Begun[] = [];
    try {
        const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
        for (const key of keys) {
            if (!key?.startsWith(BEGUN)) continue;
            let one: Begun | null = null;
            try {
                one = JSON.parse(localStorage.getItem(key) ?? "null") as Begun | null;
            } catch {
                // Not one of ours
            }
            if (fresh(one)) found.push(one);
            else localStorage.removeItem(key);
        }
    } catch {
        // No storage: what this page remembers
    }
    return found;
}

function begun(): Begun[] {
    return [...keptStarts(), ...begunByThisPage.filter(fresh)];
}

/** Who this browser started the sign-in that came back for: nobody when it did not start it. */
function startedFor(back: SignInReturn): string[] {
    return begun()
        .filter((one) => ("state" in back ? one.state === back.state : one.state === undefined))
        .map((one) => one.by);
}

/**
 * A page calls this as it starts an app's sign-in: with the app's sign-in address for an app's own, with nothing for a
 * ready-made one; and with the account it is for. Only a sign-in noted here is finished by this browser, only as that
 * account, and by this page before any other.
 */
export function noteSignInStarted(authorizeUrl?: string, account = ""): void {
    startedAt = Date.now();
    let state: string | undefined;
    if (authorizeUrl !== undefined) {
        try {
            state = new URL(authorizeUrl).searchParams.get("state") ?? "";
        } catch {
            state = "";
        }
    }
    const one: Begun = { at: startedAt, state, by: account };
    begunByThisPage = [...begunByThisPage, one].slice(-10);
    try {
        keptStarts();
        localStorage.setItem(BEGUN + Math.random().toString(36).slice(2), JSON.stringify(one));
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
 * page signed out (401) or a guest (403), or somebody else's sign-in of an app's own (404). A ready-made app's sign-in is used up by a try
 * that reaches it, and a request that may have arrived (a timeout, a lost network) counts as one.
 */
function mayStillFinish(error: unknown, back: SignInReturn): boolean {
    const { status, notSent: untouched } = (error ?? {}) as { status?: unknown; notSent?: unknown };
    return untouched === true || status === 401 || status === 403 || (status === 404 && "state" in back);
}

type FromWindow = {
    type?: unknown;
    id?: unknown;
    page?: unknown;
    state?: unknown;
    code?: unknown;
    sessionUri?: unknown;
    until?: unknown;
};

function returnedBy({ state, code, sessionUri }: FromWindow): SignInReturn | undefined {
    if (typeof sessionUri === "string" && sessionUri) return { sessionUri };
    if (typeof state === "string" && typeof code === "string") return { state, code };
    return undefined;
}

/** Starts answering sign-in windows of this site; the returned function stops. */
export function answerSignInReturns(
    finish: (back: SignInReturn) => Promise<unknown>,
    signedIn: () => boolean,
    account: () => string = () => ""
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
        // Heard too late: the window has stopped waiting for this page and may have handed it to another
        if (!back || (typeof message.until === "number" && Date.now() > message.until)) return;
        taken.add(id);
        // Another browser's sign-in, opened here: it is never finished as whoever is signed in to this one
        const startedBy = startedFor(back);
        if (!startedBy.length) {
            reply({ type: "universe-sign-in-finished", id, page, ok: false, again: false });
            return;
        }
        // Started here for another account than this page's: nothing is sent, and a page of that account may still finish it
        if (!startedBy.includes(account())) {
            taken.delete(id);
            reply({ type: "universe-sign-in-finished", id, page, ok: false, again: true });
            return;
        }
        // Said before anything is sent: the window asks another page only when this is never said
        reply({ type: "universe-sign-in-got", id, page });
        finish(back).then(
            () => {
                forgetStarted();
                reply({ type: "universe-sign-in-finished", id, page, ok: true, again: false });
            },
            (error) => {
                console.warn("Could not finish the sign-in", error);
                const again = mayStillFinish(error, back);
                // Nothing was used: this page may be asked again for the same return
                if (again) taken.delete(id);
                reply({ type: "universe-sign-in-finished", id, page, ok: false, again });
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
