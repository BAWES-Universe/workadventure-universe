import type { Readable } from "svelte/store";
import { derived, get, writable } from "svelte/store";
import { z } from "zod";
import LL from "../../i18n/i18n-svelte";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { homeToastStore } from "./HomeToast";
import { myPlacesStore } from "./OrbitPlaces";

/** Universes and worlds someone invited you to: they wait on top of Space, and in You once put aside. */

const invitationShape = z.object({
    id: z.string(),
    universe: z.object({ id: z.string(), name: z.string() }),
    /** The one world it is for, when it is not for all of the universe. */
    world: z.string().nullable(),
    role: z.string().nullable(),
    invitedBy: z.string(),
    message: z.string().nullish(),
});
const answerShape = z.object({ invitations: z.array(invitationShape) });
export type Invitation = z.infer<typeof invitationShape>;

const LATER_KEY = "homeInvitationsLater";

function readLater(): string[] {
    try {
        const kept: unknown = JSON.parse(localStorage.getItem(LATER_KEY) ?? "[]");
        return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string") : [];
    } catch {
        return [];
    }
}

const waiting = writable<Invitation[]>([]);
/** Put aside on this device: they are in You. */
const later = writable<string[]>(typeof localStorage === "undefined" ? [] : readLater());

export const invitationsStore: Readable<Invitation[]> = { subscribe: waiting.subscribe };
/** The one Space shows on top. */
export const newInvitationStore: Readable<Invitation | undefined> = derived([waiting, later], ([$waiting, $later]) =>
    $waiting.find(({ id }) => !$later.includes(id))
);

function keepLater(ids: string[]): void {
    later.set(ids);
    try {
        localStorage.setItem(LATER_KEY, JSON.stringify(ids));
    } catch {
        // Kept until the page is left.
    }
}

export async function refreshInvitations(): Promise<void> {
    try {
        const { invitations } = answerShape.parse(await botApiService.getMyInvitations());
        waiting.set(invitations);
        keepLater(get(later).filter((id) => invitations.some((invitation) => invitation.id === id)));
    } catch (error) {
        console.info("Could not read your invitations", error);
    }
}

export function answerLater({ id }: Invitation): void {
    const words = get(LL).home;
    keepLater([...get(later), id]);
    homeToastStore.show(words.space.laterYou(), {
        label: words.requests.undo(),
        run: () => keepLater(get(later).filter((other) => other !== id)),
    });
}

/** Joins, or says no. Says whether it went. */
export async function answerInvitation({ id, universe }: Invitation, accept: boolean): Promise<boolean> {
    const words = get(LL).home.space;
    try {
        await botApiService.answerInvitation(id, accept);
    } catch (error) {
        console.warn("Could not answer the invitation", error);
        homeToastStore.show(words.joinFailed());
        await refreshInvitations();
        return false;
    }
    waiting.update((all) => all.filter((invitation) => invitation.id !== id));
    if (accept) {
        homeToastStore.show(words.joined({ universe: universe.name }));
        await myPlacesStore.refresh();
    }
    return true;
}
