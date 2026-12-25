import { z } from "zod";

/**
 * Blocks and unblocks Orbit has not answered yet, kept on this device for the account that made them, so a reload does
 * not lose them (without this a lifted Block would be put back from Orbit's list).
 */
export interface UnsentRequestBlocks {
    all(): [string, boolean][];
    /** `block` undefined: nothing left to tell Orbit about this person. True when the choice is now kept on this device. */
    set(who: string, block: boolean | undefined): boolean;
    /** Orbit answered this choice. A newer one, made in another tab meanwhile, stays. */
    sent(who: string, block: boolean): void;
}

/** A choice Orbit was never told of is dropped after this: by then another device may have chosen again. */
export const UNSENT_REQUEST_BLOCK_MS = 24 * 60 * 60 * 1000;

const Schema = z.record(z.object({ block: z.boolean(), at: z.number() }));

export function unsentRequestBlocks(account: () => string | undefined): UnsentRequestBlocks {
    function read(key: string): z.infer<typeof Schema> {
        try {
            const oldest = Date.now() - UNSENT_REQUEST_BLOCK_MS;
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

    function write(key: string, unsent: z.infer<typeof Schema>): boolean {
        try {
            if (Object.keys(unsent).length === 0) localStorage.removeItem(key);
            else localStorage.setItem(key, JSON.stringify(unsent));
            return true;
        } catch (e) {
            // Storage full or refused: the choice is still sent from this page
            console.warn("Could not keep a block choice", e);
            return false;
        }
    }

    return {
        all() {
            const uuid = account();
            return uuid ? Object.entries(read(keyOf(uuid))).map(([who, choice]) => [who, choice.block]) : [];
        },
        set(who, block) {
            const uuid = account();
            if (!uuid) return false;
            const unsent = read(keyOf(uuid));
            // A choice made again goes to the end: the next page sends them in the order chosen
            delete unsent[who];
            if (block !== undefined) unsent[who] = { block, at: Date.now() };
            return write(keyOf(uuid), unsent) && block !== undefined;
        },
        sent(who, block) {
            const uuid = account();
            if (!uuid) return;
            const unsent = read(keyOf(uuid));
            if (unsent[who]?.block !== block) return;
            delete unsent[who];
            write(keyOf(uuid), unsent);
        },
    };
}
