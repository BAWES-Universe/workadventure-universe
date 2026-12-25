import { derived, get, writable } from "svelte/store";
import type { HomePerson } from "./People";
import type { LivePlace } from "./LivePlaces";
import type { Notice } from "./Notices";
import type { OpenKind, RoleWord } from "./OrbitPlaces";

/** One of several answers to a question a setting asks. */
export type HomeChoice = { value: string; label: string; hint?: string };

/**
 * What opens over everything, tabs included (HomeSheets.svelte): the place on screen, a look at another one, someone, what
 * can be started. One at a time; what was opened from one goes back to it.
 */
export type HomeSheetView =
    | { kind: "place" }
    | { kind: "tools" }
    | { kind: "peek"; place: LivePlace }
    | { kind: "new" }
    | { kind: "invite" }
    | { kind: "person"; person: HomePerson }
    | { kind: "personMore"; person: HomePerson; said?: string }
    | { kind: "ask"; person: HomePerson }
    | { kind: "block"; person: HomePerson }
    | { kind: "blocked" }
    | { kind: "choice"; title: string; options: HomeChoice[]; value: string; onSelect: (value: string) => void }
    | { kind: "requests" }
    | { kind: "search"; query: string }
    | { kind: "live"; only: string }
    | { kind: "open"; tab: OpenKind }
    | { kind: "universe"; universe: { id: string; name: string }; role: RoleWord | undefined }
    | { kind: "universeInvite"; universe: { id: string; name: string } }
    | { kind: "universeInviteRole" }
    | { kind: "status" }
    | { kind: "name" }
    | { kind: "avatar" }
    | { kind: "avatarBuild" }
    | { kind: "companion" }
    | { kind: "devices" }
    /** Before the first walk in on this device: how they look and sound. */
    | { kind: "ready"; room: string | undefined; walkIn: () => void }
    | { kind: "background" }
    | { kind: "notice"; notice: Notice }
    | { kind: "newVersion"; wasInRoom: boolean }
    | { kind: "logOut" };

const steps = writable<HomeSheetView[]>([]);

export const homeSheetStore = {
    subscribe: derived(steps, ($steps) => $steps.at(-1)).subscribe,
    /** Opens this one alone, or closes them all. */
    set(view: HomeSheetView | undefined): void {
        steps.set(view ? [view] : []);
    },
    /** Opens this one over what is open. */
    open(view: HomeSheetView): void {
        steps.update((all) => [...all, view]);
    },
    back(): void {
        steps.update((all) => all.slice(0, -1));
    },
};

/** How many are open, one over the other. */
export const homeSheetCountStore = derived(steps, ($steps) => $steps.length);

/** What is open was opened from another one. */
export const homeSheetIsDeepStore = derived(homeSheetCountStore, ($count) => $count > 1);

export function closeHomeSheet(): void {
    if (get(steps).length > 0) steps.set([]);
}
