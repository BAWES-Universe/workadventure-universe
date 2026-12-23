import { get, writable, type Readable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { userIsConnected } from "../../Stores/MenuStore";

/**
 * What all of the person's Bricks know (universe-ux #135): the list on a Brick's page, and whether a "Let all your Bricks know?"
 * card in a chat was answered. One copy for the whole game, read from Orbit: it is the person's own list, and only their own taps
 * change it.
 */

export interface SharedFact {
    id: string;
    text: string;
    /** The card it was saved from, so that card shows it was saved. */
    offerId: string | null;
}

export interface SharedFacts {
    /** "unavailable": this Orbit keeps no such list, so nothing about it is shown. */
    state: "loading" | "ready" | "failed" | "unavailable";
    facts: SharedFact[];
    /** The cards answered "Not now". */
    declined: string[];
}

/** Why Orbit would not keep the words. */
export type SharedFactRefusal = "secret" | "full" | "known" | "failed";

function parseFact(value: unknown): SharedFact | undefined {
    const { id, text, offerId } = (value ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !id || typeof text !== "string" || !text.trim()) return undefined;
    return { id, text, offerId: typeof offerId === "string" ? offerId : null };
}

export function parseSharedFacts(value: unknown): { facts: SharedFact[]; declined: string[] } | undefined {
    const { facts, declined } = (value ?? {}) as { facts?: unknown; declined?: unknown };
    if (!Array.isArray(facts)) return undefined;
    return {
        facts: facts.map(parseFact).filter((fact): fact is SharedFact => fact !== undefined),
        declined: Array.isArray(declined) ? declined.filter((id): id is string => typeof id === "string") : [],
    };
}

const store = writable<SharedFacts>({ state: "loading", facts: [], declined: [] });

export const sharedFacts: Readable<SharedFacts> = { subscribe: store.subscribe };

let reading: Promise<void> | undefined;
/** Counts the person's own changes: a read that started before one of them does not put the old list back. */
let changes = 0;

/** Counts accounts: an answer asked for under an earlier one is never kept. */
let generation = 0;

/** Another account, or signed out, on the same page: nothing of the list kept for the one before stays. */
export function forgetSharedFacts(): void {
    generation++;
    reading = undefined;
    store.set({ state: "loading", facts: [], declined: [] });
}

let watching = false;
function watchAccount(): void {
    if (watching) return;
    watching = true;
    // The service calls any changed access token an identity change: drop the list, and read it again for whoever it is now
    botApiService.onIdentityChange(() => {
        forgetSharedFacts();
        loadSharedFacts().catch((error) => console.error(error));
    });
    let signedIn = get(userIsConnected);
    // Lives as long as the game: never stopped
    // eslint-disable-next-line svelte/no-ignored-unsubscribe
    userIsConnected.subscribe((now) => {
        if (signedIn && !now) forgetSharedFacts();
        signedIn = now;
    });
}

/** Reads the list from Orbit. Calls made while one is out share it. Never throws: the state says when it failed. */
export function loadSharedFacts(): Promise<void> {
    watchAccount();
    if (reading) return reading;
    const before = changes;
    const asked = generation;
    if (get(store).state === "failed") store.update((now) => ({ ...now, state: "loading" }));
    // Asked inside the chain, so that anything it throws is a failed read and never breaks the page that asked
    reading = Promise.resolve()
        .then(() => botApiService.getSharedFacts())
        .then((answer) => {
            const read = parseSharedFacts(answer);
            if (!read) throw new Error("Orbit answered without a list");
            if (before === changes && asked === generation) store.set({ state: "ready", ...read });
        })
        .catch((error: unknown) => {
            console.warn("Could not read what all Bricks know", error);
            if (before !== changes || asked !== generation) return;
            const state = (error as { status?: unknown } | null)?.status === 404 ? "unavailable" : "failed";
            store.update((now) => (now.state === "ready" ? now : { ...now, state }));
        })
        .finally(() => {
            if (asked === generation) reading = undefined;
        });
    return reading;
}

function refusalOf(error: unknown, conflict: "full" | "known"): SharedFactRefusal {
    const status = (error as { status?: unknown } | null)?.status;
    return status === 422 ? "secret" : status === 409 ? conflict : "failed";
}

/** A fact as Orbit kept it, put in the list in its place (or at the end). */
function keep(answer: unknown): void {
    const fact = parseFact((answer as { fact?: unknown } | null)?.fact);
    if (!fact) return;
    store.update((now) => ({
        ...now,
        facts: now.facts.some((one) => one.id === fact.id)
            ? now.facts.map((one) => (one.id === fact.id ? fact : one))
            : [...now.facts, fact],
    }));
}

/** "Save for all my Bricks". Returns why not, or nothing when it is saved. */
export async function saveSharedFact(text: string, offerId: string): Promise<SharedFactRefusal | undefined> {
    const asked = generation;
    try {
        const answer = await botApiService.saveSharedFact(text, offerId);
        if (asked !== generation) return undefined;
        changes++;
        keep(answer);
        return undefined;
    } catch (error) {
        return refusalOf(error, "full");
    }
}

/** "Not now". The card closes at once; returns false when Orbit did not keep the answer. */
export async function dismissSharedFact(text: string, offerId: string): Promise<boolean> {
    const asked = generation;
    changes++;
    store.update((now) => ({ ...now, declined: [...now.declined, offerId] }));
    try {
        await botApiService.dismissSharedFact(text, offerId);
        return true;
    } catch (error) {
        console.warn("Could not keep a Not now", error);
        if (asked !== generation) return false;
        store.update((now) => ({ ...now, declined: now.declined.filter((id) => id !== offerId) }));
        return false;
    }
}

export async function editSharedFact(id: string, text: string): Promise<SharedFactRefusal | undefined> {
    const asked = generation;
    try {
        const answer = await botApiService.editSharedFact(id, text);
        if (asked !== generation) return undefined;
        changes++;
        keep(answer);
        return undefined;
    } catch (error) {
        return refusalOf(error, "known");
    }
}

/** A forgotten fact leaves the list, and the card it came from stays closed. */
function drop(id: string): void {
    changes++;
    store.update((now) => {
        const offerId = now.facts.find((one) => one.id === id)?.offerId;
        return {
            ...now,
            facts: now.facts.filter((one) => one.id !== id),
            declined: offerId ? [...now.declined, offerId] : now.declined,
        };
    });
}

/** Forget: gone from every Brick. Returns false when it could not be done. */
export async function forgetSharedFact(id: string): Promise<boolean> {
    const asked = generation;
    try {
        await botApiService.forgetSharedFact(id);
    } catch (error) {
        // Already gone (forgotten on another device, or through a Brick) is done
        if ((error as { status?: unknown } | null)?.status !== 404) {
            console.warn("Could not forget a shared fact", error);
            return false;
        }
    }
    if (asked === generation) drop(id);
    return true;
}
