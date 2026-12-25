import type { Readable } from "svelte/store";
import { get, writable } from "svelte/store";
import type { MeetGuestView, MeetPass } from "@workadventure/shared-utils/src/Meet/meet";
import type { MeetApi } from "./MeetApi";
import { MeetApiError } from "./MeetApi";

export const MEET_POLL_MS = 2000;

/** What the guest's page shows. `form` is the first screen: a name, mic and camera off, "Ask to join". */
export type GuestScreen =
    | { screen: "loading" }
    | { screen: "form"; hostName: string; busy: boolean; failed: boolean; tooMany?: boolean }
    | { screen: "waiting"; hostName: string; returning: boolean }
    | { screen: "call"; hostName: string }
    | { screen: "declined"; hostName: string; canAskAgain: boolean }
    | { screen: "left"; hostName: string }
    | { screen: "full"; hostName: string }
    | { screen: "ended"; hostName?: string };

export interface GuestFlowDependencies {
    api: Pick<MeetApi, "link" | "knock" | "guest" | "leave">;
    code: string;
    storage: Pick<Storage, "getItem" | "setItem">;
    /** Connects (or reconnects) the media room with a pass. */
    usePass(pass: MeetPass): void;
    /** The room this browser is connected to, so that a pass is only asked for when one is needed. */
    epoch(): number | undefined;
    /** Not in the call any more: drop the media room. */
    hangUp(): void;
    setTimeout?: typeof setTimeout;
    clearTimeout?: typeof clearTimeout;
}

/**
 * The guest's side of a call joined from a link. It remembers, for this link, only the secret the server gave it, so
 * that opening the link again is "I am back" (the host lets them in again) rather than a stranger.
 */
export function createGuestFlow(deps: GuestFlowDependencies) {
    const state = writable<GuestScreen>({ screen: "loading" });
    const key = `meet:${deps.code}`;
    const held: { secret: string | undefined } = { secret: deps.storage.getItem(key) ?? undefined };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let run = 0;

    const later = (step: () => void) => {
        timer = (deps.setTimeout ?? setTimeout)(step, MEET_POLL_MS);
    };
    const stopPolling = () => {
        if (timer !== undefined) (deps.clearTimeout ?? clearTimeout)(timer);
        timer = undefined;
        run += 1;
    };

    function show(view: MeetGuestView): void {
        switch (view.status) {
            case "in":
                state.set({ screen: "call", hostName: view.hostName });
                if (view.pass) deps.usePass(view.pass);
                return;
            case "waiting":
                state.set({ screen: "waiting", hostName: view.hostName, returning: view.returning });
                break;
            case "declined":
                state.set({ screen: "declined", hostName: view.hostName, canAskAgain: view.canAskAgain });
                break;
            case "left":
                state.set({ screen: "left", hostName: view.hostName });
                break;
            case "full":
                state.set({ screen: "full", hostName: view.hostName });
                break;
            case "ended":
                state.set({ screen: "ended", hostName: view.hostName });
                break;
        }
        deps.hangUp();
    }

    async function poll(mine: number): Promise<void> {
        const secret = held.secret;
        if (!secret) return;
        try {
            const view = await deps.api.guest(deps.code, secret, deps.epoch());
            if (mine !== run) return;
            show(view);
            if (view.status !== "waiting" && view.status !== "in") return;
        } catch (error) {
            console.warn("Could not ask how the call stands", error);
            if (mine !== run) return;
        }
        later(() => {
            poll(mine).catch((error) => console.error(error));
        });
    }

    /** The form, saying why the last try to ask did not go through. */
    function couldNotAsk(hostName: string, error: unknown): void {
        console.warn("Could not ask to join", error);
        const tooMany = error instanceof MeetApiError && error.status === 429;
        state.set({ screen: "form", hostName, busy: false, failed: !tooMany, tooMany });
    }

    function remember(secret: string): void {
        held.secret = secret;
        deps.storage.setItem(key, secret);
    }

    async function ask(name: string | undefined): Promise<void> {
        stopPolling();
        const mine = run;
        const answer = await deps.api.knock(deps.code, name, held.secret);
        if (mine !== run) return;
        if (answer.secret) remember(answer.secret);
        show(answer.view);
        if (answer.view.status === "waiting") {
            later(() => {
                poll(mine).catch((error) => console.error(error));
            });
        }
    }

    return {
        state: state as Readable<GuestScreen>,
        /** The page opens: the first screen, or straight back to the door for someone who already asked. */
        async open(): Promise<void> {
            const link = await deps.api.link(deps.code);
            if (link.status === "ended") {
                state.set({ screen: "ended", hostName: link.hostName });
                return;
            }
            if (held.secret) {
                try {
                    await ask(undefined);
                    return;
                } catch (error) {
                    // Any other failure keeps the secret, for the next try
                    if (!(error instanceof MeetApiError && error.status === 404)) {
                        couldNotAsk(link.hostName, error);
                        return;
                    }
                    // The server no longer knows this secret (another call, or a restart): start from the beginning
                    console.info("Starting over", error);
                    held.secret = undefined;
                }
            }
            state.set({ screen: "form", hostName: link.hostName, busy: false, failed: false });
        },
        async askToJoin(name: string): Promise<void> {
            const current = get(state);
            if (current.screen !== "form" || current.busy || !name.trim()) return;
            state.set({ ...current, busy: true, failed: false, tooMany: false });
            try {
                await ask(name);
            } catch (error) {
                couldNotAsk(current.hostName, error);
            }
        },
        /** "Ask again" after "Not now" or after leaving. */
        async askAgain(): Promise<void> {
            const current = get(state);
            try {
                await ask(undefined);
            } catch (error) {
                couldNotAsk("hostName" in current ? current.hostName ?? "" : "", error);
            }
        },
        async leave(): Promise<void> {
            const current = get(state);
            stopPolling();
            deps.hangUp();
            if (current.screen !== "call" && current.screen !== "waiting") return;
            state.set({ screen: "left", hostName: current.hostName });
            if (held.secret) await deps.api.leave(deps.code, held.secret).catch((error) => console.warn(error));
        },
        /** The media room dropped: ask at once, without waiting for the next turn. */
        checkNow(): void {
            const current = get(state);
            if (current.screen !== "call") return;
            stopPolling();
            poll(run).catch((error) => console.error(error));
        },
        destroy: stopPolling,
    };
}

export type GuestFlow = ReturnType<typeof createGuestFlow>;
