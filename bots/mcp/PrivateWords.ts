/**
 * Words that must not stay in a chat: what a person asked the Brick to forget, on the card that waits and in the question it
 * asked out loud. Every message that carries them is marked, and once the card ends they are all redacted.
 *
 * What is to be taken out is written down BEFORE the words are sent (in the shared store where there is one), so a restart
 * does not leave them: a card nobody ended has its words taken out once it expires. They are found again by their mark in
 * the chat's own history, so a send whose answer was lost is found too. Gone is never claimed: a redaction that fails is
 * tried again, and the person is told the words still show.
 */
export const PRIVATE_WORDS_KEY = 'universe.private_words';

export interface PrivateWordsRecord {
    /** The card's id: what the messages are marked with. */
    id: string;
    botId: string;
    roomId: string;
    /** The notice the card is in. It holds none of the words and stays. */
    cardEvent: string;
    arabic: boolean;
    /** When the first words were sent, and when the card expires: our clock. */
    since: number;
    until: number;
    endedAt?: number;
    /** The person was told the words still show. */
    told?: boolean;
}

export interface PrivateWordsStore {
    save(record: PrivateWordsRecord): Promise<void>;
    remove(id: string): Promise<void>;
    list(): Promise<PrivateWordsRecord[]>;
}

/** The shared store: one hash, a field per card. Null while it is away. */
export interface HashStore {
    hGetAll(key: string): Promise<Record<string, string>>;
    hSet(key: string, field: string, value: string): Promise<unknown>;
    hDel(key: string, field: string): Promise<unknown>;
}

const STORE_KEY = 'bots:private-words';

/** `expected`: a shared store is set up, so one that is away is a failure; without one nothing is written down. */
export function privateWordsStore(client: () => HashStore | null, expected: () => boolean): PrivateWordsStore {
    const up = (): HashStore | null => {
        const store = client();
        if (!store && expected()) throw new Error('shared store not connected');
        return store;
    };
    return {
        save: async (record) => void (await up()?.hSet(STORE_KEY, record.id, JSON.stringify(record))),
        remove: async (id) => void (await up()?.hDel(STORE_KEY, id)),
        list: async () => Object.values((await up()?.hGetAll(STORE_KEY)) ?? {}).map((value) => JSON.parse(value) as PrivateWordsRecord),
    };
}

export interface PrivateWordsChat {
    /** The Brick's own messages there, from `since` on, that carry this mark and are not redacted. Throws when it cannot say. */
    find(botId: string, roomId: string, mark: string, since: number): Promise<string[]>;
    redact(botId: string, roomId: string, eventId: string): Promise<void>;
}

export const stillShowsLine = (arabic: boolean): string =>
    arabic
        ? 'رسائلي السابقة عن النسيان لا تزال تعرض تلك الكلمات، فلم أستطع حذفها. سأحاول مرة أخرى.'
        : "My earlier messages about forgetting still show those words: I couldn't remove them. I'll try again.";

const SWEEP_MS = 15_000;
/** After its end a card is looked at once more this much later, for a message that landed late. */
const SETTLE_MS = 60_000;
/** A card's own end is drawn first; only then is an expired one taken care of here. */
const EXPIRY_GRACE_MS = 5_000;
const LATER_MAX_MS = 10 * 60_000;
const TELL_AFTER = 3;
/** A chat that cannot be cleared for this long (the Brick is out of it) is given up on. */
const GIVE_UP_MS = 30 * 24 * 60 * 60_000;

interface Held {
    record: PrivateWordsRecord;
    /** Draws how the card ended, while that has not reached the chat. */
    show?: () => Promise<boolean>;
    failures: number;
    nextAt: number;
}

export class PrivateWords {
    private readonly held = new Map<string, Held>();
    private readonly busy = new Set<string>();
    private readonly again = new Set<string>();
    private timer: ReturnType<typeof setInterval> | undefined;

    constructor(
        private readonly chat: PrivateWordsChat,
        private readonly store: PrivateWordsStore | undefined,
        private readonly tell: (record: PrivateWordsRecord) => Promise<void>,
        private readonly now: () => number = Date.now
    ) {}

    /** Before words are sent. Throws when it cannot be written down: then they are not sent. */
    async open(record: Omit<PrivateWordsRecord, 'since' | 'endedAt' | 'told'>): Promise<void> {
        const known = await this.find(record.id);
        const next: PrivateWordsRecord = { ...record, since: known?.record.since ?? this.now(), ...(known?.record.endedAt !== undefined ? { endedAt: known.record.endedAt } : {}), ...(known?.record.told ? { told: true } : {}) };
        await this.store?.save(next);
        this.held.set(record.id, { failures: 0, nextAt: 0, ...known, record: next });
        this.start();
    }

    /** The card ended (answered, cancelled or expired): its words are taken out now. Never throws. */
    async end(id: string, show?: () => Promise<boolean>): Promise<void> {
        const held = await this.find(id);
        if (!held) return;
        held.record.endedAt ??= this.now();
        held.show = show;
        held.nextAt = 0;
        await this.keep(held.record);
        await this.clean(held);
    }

    /** A message with the words reached the chat. One that did after the card ended is taken out right away. */
    async sent(id: string): Promise<void> {
        const held = this.held.get(id);
        if (held?.record.endedAt !== undefined) await this.clean(held);
    }

    async cardEvent(id: string): Promise<string | undefined> {
        return (await this.find(id))?.record.cardEvent;
    }

    /** Every card that ended or expired and may still have words in a chat, also from before a restart. Never throws. */
    async sweep(): Promise<void> {
        const kept = await this.store?.list().catch(() => [] as PrivateWordsRecord[]);
        for (const record of kept ?? []) {
            const held = this.held.get(record.id);
            // Another bot server may have ended it, or given it more time
            if (held) held.record = record;
            else this.held.set(record.id, { record, failures: 0, nextAt: 0 });
        }
        for (const held of [...this.held.values()]) {
            const { record } = held;
            if (record.endedAt === undefined && this.now() < record.until + EXPIRY_GRACE_MS) continue;
            if (this.now() < held.nextAt) continue;
            if (record.endedAt === undefined) {
                record.endedAt = this.now();
                await this.keep(record);
            }
            await this.clean(held);
        }
    }

    start(): void {
        if (this.timer) return;
        this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
        this.timer.unref?.();
    }

    private async find(id: string): Promise<Held | undefined> {
        const held = this.held.get(id);
        if (held) return held;
        const record = (await this.store?.list().catch(() => []))?.find((one) => one.id === id);
        if (!record) return undefined;
        const found: Held = { record, failures: 0, nextAt: 0 };
        this.held.set(id, found);
        return found;
    }

    private async keep(record: PrivateWordsRecord): Promise<void> {
        await this.store?.save(record).catch((error) => console.warn('[PrivateWords] Could not write down a card to clear:', error instanceof Error ? error.message : error));
    }

    private async clean(held: Held): Promise<void> {
        const { id, botId, roomId, since } = held.record;
        if (this.busy.has(id)) return void this.again.add(id);
        this.busy.add(id);
        try {
            if (held.show && (await held.show().catch(() => false))) held.show = undefined;
            const events = await this.chat.find(botId, roomId, id, since);
            let failed: unknown;
            for (const eventId of events) await this.chat.redact(botId, roomId, eventId).catch((error) => (failed = error));
            if (failed) throw failed;
            held.failures = 0;
            const endedAt = held.record.endedAt;
            // Gone once a later look finds nothing left
            if (!events.length && !held.show && endedAt !== undefined && this.now() - endedAt >= SETTLE_MS) await this.forget(id);
        } catch (error) {
            console.warn(`[PrivateWords] Could not take the words of ${id} out of the chat:`, error instanceof Error ? error.message : error);
            held.failures++;
            held.nextAt = this.now() + Math.min(SWEEP_MS * 2 ** (held.failures - 1), LATER_MAX_MS);
            if (held.failures >= TELL_AFTER && !held.record.told) {
                await this.tell(held.record).then(
                    async () => {
                        held.record.told = true;
                        await this.keep(held.record);
                    },
                    () => undefined
                );
            }
            if (this.now() - since >= GIVE_UP_MS) await this.forget(id);
        } finally {
            this.busy.delete(id);
        }
        if (this.again.delete(id)) await this.clean(held);
    }

    private async forget(id: string): Promise<void> {
        await this.store?.remove(id).then(
            () => this.held.delete(id),
            () => undefined
        );
        if (!this.store) this.held.delete(id);
    }
}
