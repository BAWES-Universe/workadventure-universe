import { z } from "zod";

/**
 * A choice's place among the others, kept with it and the same on every try: Orbit orders one browser's choices by its
 * count, and lifts a Block only for someone whose list was read after it was stored.
 */
export interface ChoiceFrom {
    device?: string;
    seq?: number;
    /** `readAt` of the list its maker was looking at. */
    seen?: number;
    /** The open page it was made in: two tabs can be given one count. Kept here only, never sent. */
    tab?: string;
}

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
    /** The place noted with that choice. */
    from(who: string): ChoiceFrom | undefined;
    /** A place for a choice made now, higher than any given before in this browser. */
    next(): ChoiceFrom;
    /** A choice made. `done`: a later page has nothing to send for it. `chosenAt`: when, 0 when that is not known. */
    set(who: string, block: boolean, done?: boolean, chosenAt?: number, from?: ChoiceFrom): void;
    /**
     * Orbit answered this choice, sent with the place `from`. A newer one, made in another tab meanwhile, stays to be
     * sent, also when it says the same. `forget`: keep nothing.
     */
    sent(who: string, block: boolean, from: ChoiceFrom | undefined, forget?: boolean): void;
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
        from: z
            .object({
                device: z.string().optional(),
                seq: z.number().optional(),
                seen: z.number().optional(),
                tab: z.string().optional(),
            })
            .optional(),
    })
);

/** This browser's name among a person's devices, and the last count it gave: shared by its tabs. */
const DEVICE_KEY = "requestBlocksDevice";
const SEQ_KEY = "requestBlocksSeq";

function randomName(): string {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** From the clock, and never the same or lower twice, also when the clock is set back. */
function nextChoice(): ChoiceFrom {
    try {
        let device = localStorage.getItem(DEVICE_KEY);
        if (!device) {
            device = randomName();
            localStorage.setItem(DEVICE_KEY, device);
        }
        const seq = Math.max(Date.now(), (Number(localStorage.getItem(SEQ_KEY)) || 0) + 1);
        localStorage.setItem(SEQ_KEY, String(seq));
        return { device, seq };
    } catch (e) {
        console.warn("Could not number a block choice", e);
        return {};
    }
}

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
    const tab = randomName();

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
        from(who) {
            return kept()[who]?.from;
        },
        next: () => ({ ...nextChoice(), tab }),
        set(who, block, done = false, chosenAt = Date.now(), from = undefined) {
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
                ...(from ? { from } : {}),
            };
            write(keyOf(uuid), all);
        },
        sent(who, block, from, forget = false) {
            const uuid = account();
            if (!uuid) return;
            const all = read(keyOf(uuid));
            const kept = all[who];
            const same =
                kept?.from?.seq === from?.seq && kept?.from?.device === from?.device && kept?.from?.tab === from?.tab;
            if (kept?.block !== block || !same) return;
            if (forget) delete all[who];
            else all[who] = { ...all[who], done: true, told: true };
            write(keyOf(uuid), all);
        },
        signOuts() {
            // Read inside a store, where a throw would stall every store
            try {
                const uuid = account();
                return (uuid ? localStorage.getItem(signedOutKey(uuid)) : null) ?? "";
            } catch (e) {
                console.warn("Could not read the sign-out count", e);
                return "";
            }
        },
    };
}
