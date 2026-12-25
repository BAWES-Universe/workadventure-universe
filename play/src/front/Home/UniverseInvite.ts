import { get, writable } from "svelte/store";
import { z } from "zod";
import LL from "../../i18n/i18n-svelte";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { homeSheetStore } from "./HomeSheets";
import { homeToastStore } from "./HomeToast";

/** Asking someone to join a universe (UniverseInviteSheet.svelte): who can be asked, and as what. Orbit decides both. */

const answerShape = z.object({
    people: z.array(
        z.object({
            userId: z.string(),
            name: z.string(),
            friend: z.boolean().catch(false),
            woka: z.array(z.string()).catch([]),
        })
    ),
    /** What you may make them besides a member. */
    roles: z.array(z.object({ id: z.string(), key: z.string(), name: z.string(), color: z.string() })),
});
type Answer = z.infer<typeof answerShape>;
export type Invitee = Answer["people"][number];
export type GivenRole = Answer["roles"][number];

/** A shorter name finds nobody. */
const SEARCH_FROM = 2;

export interface UniverseInviteState {
    universeId: string;
    status: "loading" | "ready" | "failed";
    query: string;
    people: Invitee[];
    roles: GivenRole[];
    /** Stays picked while another name is looked for. */
    picked: Invitee | undefined;
    /** Without one they join as a member. */
    role: GivenRole | undefined;
}

const empty = (universeId: string): UniverseInviteState => ({
    universeId,
    status: "loading",
    query: "",
    people: [],
    roles: [],
    picked: undefined,
    role: undefined,
});
const state = writable<UniverseInviteState>(empty(""));
let asks = 0;

async function ask(): Promise<void> {
    const mine = ++asks;
    const { universeId, query } = get(state);
    const typed = query.trim();
    state.update((now) => ({ ...now, status: "loading" }));
    try {
        const answer = answerShape.parse(
            await botApiService.whoToInvite(universeId, typed.length >= SEARCH_FROM ? typed : "")
        );
        if (mine !== asks) return;
        state.update((now) => ({
            ...now,
            ...answer,
            status: "ready",
            picked: now.picked ?? (typed === "" ? answer.people[0] : undefined),
        }));
    } catch (error) {
        console.info("Could not read who to invite", error);
        if (mine === asks) state.update((now) => ({ ...now, status: "failed" }));
    }
}

export const universeInviteStore = {
    subscribe: state.subscribe,
    search(query: string): Promise<void> {
        state.update((now) => ({ ...now, query }));
        return ask();
    },
    retry: ask,
    pick(person: Invitee): void {
        state.update((now) => ({ ...now, picked: person }));
    },
    giveRole(role: GivenRole | undefined): void {
        state.update((now) => ({ ...now, role }));
    },
};

/** Opens the sheet afresh, over what is open. */
export async function openUniverseInvite(universe: { id: string; name: string }): Promise<void> {
    state.set(empty(universe.id));
    homeSheetStore.open({ kind: "universeInvite", universe });
    await ask();
}

/** Sends it. Says whether it went. */
export async function sendUniverseInvitation(): Promise<boolean> {
    const { universeId, picked, role } = get(state);
    if (!picked) return false;
    const words = get(LL).home.space;
    try {
        await botApiService.inviteToUniverse(universeId, picked.userId, role?.id);
    } catch (error) {
        console.warn("Could not send the invitation", error);
        homeToastStore.show(words.inviteFailed({ name: picked.name }));
        return false;
    }
    homeToastStore.show(words.inviteSent({ name: picked.name }));
    return true;
}
