import { get, writable, type Readable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { userIsConnected } from "../../Stores/MenuStore";

/**
 * How the person likes things done in one of their own Bricks (universe-ux #135): what it kept when they corrected it. One list a
 * Brick, read from Orbit and shared by the chat line, the Memory list and the chat menu; only the person's own taps change it here.
 */

export interface Correction {
    id: string;
    text: string;
    /** When the line it came from was said, in milliseconds. */
    saidAt: number | null;
}

export interface Corrections {
    /** "unavailable": this Orbit keeps none, or the Brick is not theirs: nothing about them is shown. */
    state: "loading" | "ready" | "failed" | "unavailable";
    learn: boolean;
    items: Correction[];
}

/** Why Orbit would not keep the new words. */
export type CorrectionRefusal = "secret" | "known" | "failed";

export interface CorrectionList {
    subscribe: Readable<Corrections>["subscribe"];
    /** Reads it from Orbit. A read asked for while one is out is made again after it, so it is never older than the ask. */
    load(): Promise<void>;
    edit(id: string, text: string): Promise<CorrectionRefusal | undefined>;
    /** Forget, or Undo: it goes at once and comes back if Orbit refuses. True when it is forgotten. */
    forget(id: string): Promise<boolean>;
    setLearn(learn: boolean): Promise<boolean>;
}

function parseOne(value: unknown): Correction | undefined {
    const { id, text, saidAt } = (value ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !id || typeof text !== "string" || !text.trim()) return undefined;
    const at = typeof saidAt === "string" ? Date.parse(saidAt) : NaN;
    return { id, text, saidAt: Number.isFinite(at) ? at : null };
}

export function parseCorrections(value: unknown): { learn: boolean; items: Correction[] } | undefined {
    const { learn, items } = (value ?? {}) as { learn?: unknown; items?: unknown };
    if (!Array.isArray(items)) return undefined;
    return { learn: learn === true, items: items.map(parseOne).filter((one): one is Correction => one !== undefined) };
}

const statusOf = (error: unknown) => (error as { status?: unknown } | null)?.status;

const EMPTY: Corrections = { state: "loading", learn: true, items: [] };

function makeList(botId: string, current: () => boolean): CorrectionList {
    const store = writable<Corrections>(EMPTY);
    let reading: Promise<void> | undefined;
    let next: Promise<void> | undefined;
    /** Counts the person's own changes: a read that started before one of them does not put the old list back. */
    let changes = 0;

    function read(): Promise<void> {
        const before = changes;
        return Promise.resolve()
            .then(() => botApiService.getCorrections(botId))
            .then((answer) => {
                const got = parseCorrections(answer);
                if (!got) throw new Error("Orbit answered without a list");
                if (before === changes && current()) store.set({ state: "ready", ...got });
            })
            .catch((error: unknown) => {
                if (before !== changes || !current()) return;
                const state = statusOf(error) === 404 ? "unavailable" : "failed";
                if (state === "failed") console.warn("Could not read how they like things done", error);
                store.update((now) => (state === "failed" && now.state === "ready" ? now : { ...now, state }));
            });
    }

    function load(): Promise<void> {
        if (!reading) {
            reading = read().finally(() => (reading = undefined));
            return reading;
        }
        next ??= reading.then(() => {
            next = undefined;
            return load();
        });
        return next;
    }

    return {
        subscribe: store.subscribe,
        load,
        async edit(id, text) {
            try {
                const answer = await botApiService.editCorrection(botId, id, text);
                const kept = parseOne((answer as { item?: unknown } | null)?.item);
                changes++;
                if (kept)
                    store.update((now) => ({ ...now, items: now.items.map((one) => (one.id === id ? kept : one)) }));
                return undefined;
            } catch (error) {
                const status = statusOf(error);
                return status === 422 ? "secret" : status === 409 ? "known" : "failed";
            }
        },
        async forget(id) {
            const before = get(store);
            changes++;
            store.update((now) => ({ ...now, items: now.items.filter((one) => one.id !== id) }));
            try {
                await botApiService.forgetCorrection(botId, id);
                return true;
            } catch (error) {
                // Already gone (forgotten on another device, or in the chat) is done
                if (statusOf(error) === 404) return true;
                console.warn("Could not forget how they like something done", error);
                changes++;
                const back = before.items.find((one) => one.id === id);
                if (back) store.update((now) => ({ ...now, items: [back, ...now.items] }));
                return false;
            }
        },
        async setLearn(learn) {
            const was = get(store).learn;
            changes++;
            store.update((now) => ({ ...now, learn }));
            try {
                await botApiService.setLearnCorrections(botId, learn);
                return true;
            } catch (error) {
                console.warn("Could not change whether it learns", error);
                changes++;
                store.update((now) => ({ ...now, learn: was }));
                return false;
            }
        },
    };
}

let lists = new Map<string, CorrectionList>();
/** Counts accounts: what was read for one is never shown to another. */
let generation = 0;

/** Another account, or signed out, on the same page: nothing kept for the one before stays. */
export function forgetCorrectionLists(): void {
    generation++;
    lists = new Map();
}

let watching = false;
function watchAccount(): void {
    if (watching) return;
    watching = true;
    botApiService.onIdentityChange(() => forgetCorrectionLists());
    let signedIn = get(userIsConnected);
    // Lives as long as the game: never stopped
    // eslint-disable-next-line svelte/no-ignored-unsubscribe
    userIsConnected.subscribe((now) => {
        if (signedIn && !now) forgetCorrectionLists();
        signedIn = now;
    });
}

export function correctionList(botId: string): CorrectionList {
    watchAccount();
    let list = lists.get(botId);
    if (!list) {
        const mine = generation;
        list = makeList(botId, () => mine === generation);
        lists.set(botId, list);
    }
    return list;
}
