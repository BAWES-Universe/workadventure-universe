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
    /** When that choice was made; 0 when that is not known, undefined when none is kept. */
    chosenAt(who: string): number | undefined;
    /** A choice made. `done`: a later page has nothing to send for it. `chosenAt`: when, 0 when that is not known. */
    set(who: string, block: boolean, done?: boolean, chosenAt?: number): void;
    /** Orbit answered this choice. A newer one, made in another tab meanwhile, stays to be sent. `forget`: keep nothing. */
    sent(who: string, block: boolean, forget?: boolean): void;
    /** Changes each time this account signs out on this device, in any tab. */
    signOuts(): string;
}

/**
 * An unblock Orbit was never told of is not sent by a new page after this: by then another device may have blocked again,
 * and a late unblock would lift that. A Block is sent however late, as long as it is remembered.
 */
export const UNSENT_REQUEST_BLOCK_MS = 24 * 60 * 60 * 1000;
/** How long any choice is remembered, for a tab that still has an older one waiting. */
const KEPT_MS = 30 * UNSENT_REQUEST_BLOCK_MS;

const Schema = z.record(
    z.object({
        block: z.boolean(),
        at: z.number(),
        done: z.boolean().optional(),
        /** Orbit answered it: `done` alone can also mean that the chat itself names the person to the next page. */
        told: z.boolean().optional(),
        undated: z.boolean().optional(),
    })
);

function keyOf(uuid: string): string {
    return `unsentRequestBlocks:${uuid}`;
}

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

function write(key: string, kept: z.infer<typeof Schema>): void {
    try {
        if (Object.keys(kept).length === 0) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(kept));
    } catch (e) {
        // Storage full or refused: the choice is still sent from this page
        console.warn("Could not keep a block choice", e);
    }
}

function signedOutKey(uuid: string): string {
    return `requestBlocksSignedOut:${uuid}`;
}

/** Whether a new page still has this to send. */
function waiting(choice: z.infer<typeof Schema>[string]): boolean {
    return !choice.done && (choice.block || choice.at > Date.now() - UNSENT_REQUEST_BLOCK_MS);
}

/** Signing out leaves behind only what Orbit has still to be told: who was blocked before does not stay on the device. */
export function forgetSentRequestBlocks(account: string | undefined): void {
    if (!account) return;
    const key = keyOf(account);
    // A chat Block Orbit was not told of too: the next page reads it from the chat, but only this says when it was made
    const owed = (choice: z.infer<typeof Schema>[string]) => waiting(choice) || (choice.block && !choice.told);
    write(key, Object.fromEntries(Object.entries(read(key)).filter(([, choice]) => owed(choice))));
    try {
        // Names nobody: it tells every open page that what it still holds is for the next sign-in to send
        localStorage.setItem(signedOutKey(account), `${Date.now()}-${Math.random()}`);
    } catch (e) {
        console.warn("Could not note the sign-out", e);
    }
}

export function unsentRequestBlocks(account: () => string | undefined): UnsentRequestBlocks {
    function kept(): z.infer<typeof Schema> {
        const uuid = account();
        return uuid ? read(keyOf(uuid)) : {};
    }

    return {
        all() {
            return Object.entries(kept())
                .filter(([, choice]) => waiting(choice))
                .map(([who, choice]) => [who, choice.block]);
        },
        latest(who) {
            return kept()[who]?.block;
        },
        chosenAt(who) {
            const choice = kept()[who];
            return choice?.undated ? 0 : choice?.at;
        },
        set(who, block, done = false, chosenAt = Date.now()) {
            const uuid = account();
            if (!uuid) return;
            const all = read(keyOf(uuid));
            // A choice made again goes to the end: the next page sends them in the order chosen
            delete all[who];
            // `at` also says how long it is kept, so one with no known time is kept from now
            all[who] = {
                block,
                at: chosenAt || Date.now(),
                ...(done ? { done } : {}),
                ...(chosenAt ? {} : { undated: true }),
            };
            write(keyOf(uuid), all);
        },
        sent(who, block, forget = false) {
            const uuid = account();
            if (!uuid) return;
            const all = read(keyOf(uuid));
            if (all[who]?.block !== block) return;
            if (forget) delete all[who];
            else all[who] = { ...all[who], done: true, told: true };
            write(keyOf(uuid), all);
        },
        signOuts() {
            const uuid = account();
            return (uuid ? localStorage.getItem(signedOutKey(uuid)) : null) ?? "";
        },
    };
}
