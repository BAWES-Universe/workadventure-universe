import { z } from "zod";

/**
 * The last Block or unblock made about each person, kept on this device for the account that made them. One Orbit has not
 * answered is sent by the next page (without this a lifted Block would be put back from Orbit's list), and one made in
 * another tab says which was the later.
 */
export interface UnsentRequestBlocks {
    /** What a new page still has to send. */
    all(): [string, boolean][];
    /** The last choice kept about this person, sent or not. */
    latest(who: string): boolean | undefined;
    /** A choice made. `done`: a later page has nothing to send for it. */
    set(who: string, block: boolean, done?: boolean): void;
    /** Orbit answered this choice. A newer one, made in another tab meanwhile, stays to be sent. */
    sent(who: string, block: boolean): void;
}

/** A choice Orbit was never told of is not sent by a new page after this: by then another device may have chosen again. */
export const UNSENT_REQUEST_BLOCK_MS = 24 * 60 * 60 * 1000;
/** How long any choice is remembered, for a tab that still has an older one waiting. */
const KEPT_MS = 30 * UNSENT_REQUEST_BLOCK_MS;

const Schema = z.record(z.object({ block: z.boolean(), at: z.number(), done: z.boolean().optional() }));

export function unsentRequestBlocks(account: () => string | undefined): UnsentRequestBlocks {
    function read(key: string): z.infer<typeof Schema> {
        try {
            const oldest = Date.now() - KEPT_MS;
            const all = Schema.parse(JSON.parse(localStorage.getItem(key) ?? "{}"));
            return Object.fromEntries(Object.entries(all).filter(([, choice]) => choice.at > oldest));
        } catch (e) {
            console.warn("Could not read the kept block choices", e);
            return {};
        }
    }

    function keyOf(uuid: string): string {
        return `unsentRequestBlocks:${uuid}`;
    }

    function write(key: string, kept: z.infer<typeof Schema>): void {
        try {
            if (Object.keys(kept).length === 0) localStorage.removeItem(key);
            else localStorage.setItem(key, JSON.stringify(kept));
        } catch (e) {
            // Storage full or refused: the choice is still sent from this page
            console.warn("Could not keep a block choice", e);
        }
    }

    function kept(): z.infer<typeof Schema> {
        const uuid = account();
        return uuid ? read(keyOf(uuid)) : {};
    }

    return {
        all() {
            const oldest = Date.now() - UNSENT_REQUEST_BLOCK_MS;
            return Object.entries(kept())
                .filter(([, choice]) => !choice.done && choice.at > oldest)
                .map(([who, choice]) => [who, choice.block]);
        },
        latest(who) {
            return kept()[who]?.block;
        },
        set(who, block, done = false) {
            const uuid = account();
            if (!uuid) return;
            const all = read(keyOf(uuid));
            // A choice made again goes to the end: the next page sends them in the order chosen
            delete all[who];
            all[who] = { block, at: Date.now(), ...(done ? { done } : {}) };
            write(keyOf(uuid), all);
        },
        sent(who, block) {
            const uuid = account();
            if (!uuid) return;
            const all = read(keyOf(uuid));
            if (all[who]?.block !== block) return;
            all[who].done = true;
            write(keyOf(uuid), all);
        },
    };
}
