import type { Readable } from "svelte/store";
import { get, writable } from "svelte/store";
import type { MeetPass, MeetPerson } from "@workadventure/shared-utils/src/Meet/meet";
import type { MeetApi } from "./MeetApi";
import { MeetApiError } from "./MeetApi";
import { MEET_POLL_MS } from "./GuestFlow";

export interface HostCallState {
    waiting: MeetPerson[];
    people: MeetPerson[];
    /** Why the last "Let in" did not work. */
    refusal?: "full";
}

export interface HostFlowDependencies {
    api: Pick<MeetApi, "hostState" | "admit" | "decline" | "remove" | "end">;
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

    const stop = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        run += 1;
    };

    const finish = () => {
        if (over) return;
        over = true;
        stop();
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
            state.update((current) => ({ ...current, waiting: view.waiting, people: view.people }));
            if (view.pass) deps.usePass(view.pass);
        } catch (error) {
            if (mine !== run) return;
            if (error instanceof MeetApiError && error.status === 404) {
                finish();
                return;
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
        remove: async (guestId: string): Promise<void> => {
            if (!get(state).people.some((person) => person.id === guestId)) return;
            state.update((current) => ({
                ...current,
                people: current.people.filter((person) => person.id !== guestId),
            }));
            await deps.api.remove(deps.code, guestId).catch((error) => console.warn(error));
            checkNow();
        },
        /** The red button: the call ends for everyone and the link stops. */
        end: async (): Promise<void> => {
            stop();
            await deps.api.end(deps.code).catch((error) => console.warn(error));
            finish();
        },
        destroy: stop,
    };
}

export type HostFlow = ReturnType<typeof createHostFlow>;
