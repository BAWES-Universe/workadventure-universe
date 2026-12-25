import type { Readable } from "svelte/store";
import { writable } from "svelte/store";
import type { MeetPass, MeetPerson } from "@workadventure/shared-utils/src/Meet/meet";
import type { MeetApi } from "./MeetApi";
import { MeetApiError } from "./MeetApi";
import { MEET_POLL_MS } from "./GuestFlow";

export interface HostCallState {
    waiting: MeetPerson[];
    people: MeetPerson[];
    /** Why the last "Let in" did not work. */
    refusal?: "full";
    /** The server does not know the call, while this browser may still be in its media room. */
    outOfTouch?: boolean;
    /** The call could not be ended: people may still be in it. */
    endFailed?: boolean;
}

/**
 * How many times in a row the server must not know the call, with no media room either, before the screen closes: one
 * such answer can come from a server that does not hold it.
 */
export const HOST_LOST_AFTER = 5;

/** How long "Couldn't end the call" stays up: a second tap on the red button leaves only while it is there. */
export const END_WARNING_MS = 10_000;

/**
 * A tap this soon after the warning is still the double tap that brought it (an end with no network fails at once),
 * not an answer to it: twice the usual double-click time.
 */
export const END_AGAIN_AFTER_MS = 1_000;

/** An end with no answer after this long counts as one that could not be done. */
export const END_TIMEOUT_MS = 5_000;

export interface HostFlowDependencies {
    api: Pick<MeetApi, "hostState" | "admit" | "decline" | "declineAll" | "remove" | "end">;
    code: string;
    usePass(pass: MeetPass): void;
    epoch(): number | undefined;
    /** The call is over (ended here, expired, or the server restarted). */
    onEnded(): void;
}

/** The host's side of a call joined from a link: who is at the door, who is in, and the host's say over both. */
export function createHostFlow(deps: HostFlowDependencies) {
    const state = writable<HostCallState>({ waiting: [], people: [] });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let run = 0;
    let over = false;
    let notFound = 0;
    let ending = false;
    let warnedAt: number | undefined;
    let warningTimer: ReturnType<typeof setTimeout> | undefined;

    const dropWarning = () => {
        if (warningTimer !== undefined) clearTimeout(warningTimer);
        warningTimer = undefined;
        warnedAt = undefined;
        state.update((current) => ({ ...current, endFailed: false }));
    };

    const warnNotEnded = () => {
        if (over || warnedAt !== undefined) return;
        warnedAt = Date.now();
        state.update((current) => ({ ...current, endFailed: true }));
        warningTimer = setTimeout(dropWarning, END_WARNING_MS);
    };

    const stop = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        run += 1;
    };

    const finish = () => {
        if (over) return;
        over = true;
        stop();
        dropWarning();
        deps.onEnded();
    };

    async function poll(mine: number): Promise<void> {
        try {
            const view = await deps.api.hostState(deps.code, deps.epoch());
            if (mine !== run) return;
            if (view.status === "ended") {
                finish();
                return;
            }
            notFound = 0;
            state.update((current) => ({
                ...current,
                waiting: view.waiting,
                people: view.people,
                outOfTouch: false,
            }));
            if (view.pass) deps.usePass(view.pass);
        } catch (error) {
            if (mine !== run) return;
            if (error instanceof MeetApiError && error.status === 404) {
                // Connected to the call's media room: the others may be too, so the screen stays
                notFound = deps.epoch() === undefined ? notFound + 1 : 0;
                if (notFound >= HOST_LOST_AFTER) {
                    finish();
                    return;
                }
                state.update((current) => ({ ...current, outOfTouch: true }));
            }
            console.warn("Could not ask how the call stands", error);
        }
        timer = setTimeout(() => {
            poll(mine).catch((error) => console.error(error));
        }, MEET_POLL_MS);
    }

    const checkNow = () => {
        if (over) return;
        stop();
        poll(run).catch((error) => console.error(error));
    };

    const endInTime = () =>
        new Promise<void>((resolve, reject) => {
            const limit = setTimeout(() => reject(new Error("The call was not ended in time")), END_TIMEOUT_MS);
            deps.api
                .end(deps.code)
                .then(() => resolve(), reject)
                .finally(() => clearTimeout(limit));
        });

    async function decide(action: () => Promise<unknown>, guestId: string): Promise<void> {
        // The card goes at once: the next poll brings what the server says
        state.update((current) => ({
            ...current,
            refusal: undefined,
            waiting: current.waiting.filter((person) => person.id !== guestId),
        }));
        try {
            await action();
        } catch (error) {
            if (error instanceof MeetApiError && error.reason === "full") {
                state.update((current) => ({ ...current, refusal: "full" }));
            } else {
                console.warn("The call did not take that", error);
            }
        }
        checkNow();
    }

    return {
        state: state as Readable<HostCallState>,
        start: checkNow,
        checkNow,
        admit: (guestId: string) => decide(() => deps.api.admit(deps.code, guestId), guestId),
        decline: (guestId: string) => decide(() => deps.api.decline(deps.code, guestId), guestId),
        declineAll: async (): Promise<void> => {
            state.update((current) => ({ ...current, refusal: undefined, waiting: [] }));
            await deps.api.declineAll(deps.code).catch((error) => console.warn(error));
            checkNow();
        },
        /** Also for someone the last answer no longer had as in: the server decides. */
        remove: async (guestId: string): Promise<void> => {
            state.update((current) => ({
                ...current,
                people: current.people.filter((person) => person.id !== guestId),
            }));
            await deps.api.remove(deps.code, guestId).catch((error) => console.warn(error));
            checkNow();
        },
        /**
         * The red button: the call ends for everyone and the link stops. The screen closes once the server says so; if
         * it cannot, or does not answer in time, it says that, and another tap while it says so leaves all the same. A
         * tap while one is still on its way does nothing.
         */
        end: async (): Promise<void> => {
            if (ending || over) return;
            ending = true;
            const leaveAnyway = warnedAt !== undefined && Date.now() - warnedAt >= END_AGAIN_AFTER_MS;
            stop();
            try {
                await endInTime().finally(() => {
                    ending = false;
                });
            } catch (error) {
                console.warn("Could not end the call", error);
                if (!leaveAnyway) {
                    warnNotEnded();
                    checkNow();
                    return;
                }
            }
            finish();
        },
        destroy: () => {
            stop();
            dropWarning();
            over = true;
        },
    };
}

export type HostFlow = ReturnType<typeof createHostFlow>;
