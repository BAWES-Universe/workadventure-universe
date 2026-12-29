import type { FriendQuestion, Preview } from './FriendAskDraft';
import { friendTurn, proposalOf, type DirectTurn, type FriendTurn, type Proposal, type ReadEvent } from './FriendAskTool';

type Kind = 'offer' | 'request' | 'draft' | 'waiting' | 'result';
export type Delivery = {
    id: string;
    lease: string;
    kind: Kind;
    botId: string;
    matrixUserId: string | null;
    askId: string;
    roomId?: string;
    ownerName?: string;
    question?: string;
    locale?: 'en' | 'ar';
    askerUuid?: string;
    today?: string;
    known?: string[];
    /** Orbit already holds this ask's draft: none is written, or paid for, again. */
    drafted?: boolean;
};
type Attempt = Pick<Delivery, 'id' | 'lease'>;
export type Operation = Proposal | { action: 'claim' } | (Attempt & { action: 'prepare' } & Preview) | (Attempt & { action: 'finish'; eventId: string });
type Receipt = { more?: boolean; job?: Delivery | null; offerId?: string | null; matches?: string[]; post?: boolean; ok?: boolean };
type Orbit = (operation: Operation) => Promise<Receipt | null>;
type Matrix = {
    stopped: () => boolean;
    read: ReadEvent;
    send: (job: Delivery & { matrixUserId: string }, content: Record<string, unknown>, txn: string) => Promise<string | undefined>;
    draft: (botId: string, question: FriendQuestion) => Promise<Preview>;
};

// Same cadence as a pending approval under https://www.rfc-editor.org/rfc/rfc8628#section-3.5.
// Bound an individual Orbit request to one poll period. Never run overlapping polls here.
const POLL_MS = 5_000;
// Saving a draft may first read the person's calendar, another company's server.
const PREPARE_MS = 30_000;
/** Drafts written at once. Each takes a model call and may take a calendar read. */
const DRAFTS_AT_ONCE = 3;

export function orbitFor(base: string, token: string, transport = fetch): Orbit {
    const url = new URL(base);
    url.search = url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '') + '/api/brick-friends/runner';
    return async (operation) => {
        const response = await transport(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            redirect: 'error',
            signal: AbortSignal.timeout(operation.action === 'prepare' ? PREPARE_MS : POLL_MS),
            body: JSON.stringify(operation),
        });
        // Older Orbit. No new UI or warning, and normal DMs continue.
        if (response.status === 404 || response.status === 405) return null;
        if (!response.ok) throw Object.assign(new Error('Orbit could not confirm the request.'), { status: response.status });
        return (await response.json()) as Receipt;
    };
}

const fallback: Record<Kind, [string, string]> = {
    offer: ['Review your question.', 'راجع سؤالك.'],
    request: ['Your Brick has an update.', 'لديك تحديث من بريك.'],
    draft: ['A friend’s Brick asked you a question.', 'وصلك سؤال من بريك صديق.'],
    waiting: ['Waiting for an answer.', 'بانتظار الرد.'],
    result: ['Your Brick has an update.', 'لديك تحديث من بريك.'],
};

/**
 * The Matrix timeline is only a pointer to the current, viewer-specific card in Orbit.
 * No draft, result, reason, calendar data or friend's text in a notification, transcript or memory.
 * A client reopens the same record even after Stop / End or a late Matrix retry.
 */
export class FriendAskRunner {
    private busy = false;
    /** Whether Orbit has friends' Bricks at all: until it says so, no turn is offered the tool. */
    private supported = false;
    /** Drafts whose save Orbit has not confirmed: a retry saves the same words and pays for no second call. */
    private readonly drafts = new Map<string, Preview>();
    /** Drafts being written now, by ask. */
    private readonly writing = new Map<string, Promise<void>>();

    constructor(
        private readonly orbit: Orbit,
        private readonly matrix: Matrix
    ) {}

    /** Whether this turn may offer to ask a friend. Nothing is created here. */
    async turn(turn: DirectTurn): Promise<FriendTurn | null> {
        if (this.matrix.stopped() || !this.supported) return null;
        return friendTurn(turn, this.matrix.read).catch(() => null);
    }

    /** The reply to a turn in which the Brick called the tool: the offer card, or why there is none. */
    async offer(turn: FriendTurn, text: string) {
        const proposal = proposalOf(turn);
        if (!proposal) return;
        const ar = /\p{Script=Arabic}/u.test(text);
        const say = (words: string) => ({ text: words, media: [] });
        try {
            // The Matrix event id is the operation key. Repeat the identical proposal after
            // a lost response, never a fresh one (https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2).
            const receipt = await this.orbit(proposal).catch(() => this.orbit(proposal));
            if (receipt?.offerId) {
                this.wake();
                // Orbit owns the owed card, which shows the exact question.
                return { ...say(''), answeredTogether: true };
            }
            if (receipt?.matches?.length) {
                const spoken = receipt.matches.map((name) => name.normalize('NFKC').trim().toLowerCase().split(/\s+/).join(' '));
                // The same name twice can't be told apart in words
                if (new Set(spoken).size < spoken.length)
                    return say(
                        ar
                            ? 'أكثر من صديق بهذا الاسم. اختر صديقك من صفحة البريكات.'
                            : 'More than one friend has that name. Choose your friend on the Bricks page.'
                    );
                const names = receipt.matches.join(ar ? '، ' : ', ');
                return say(
                    ar
                        ? `أكثر من صديق بهذا الاسم: ${names}. من تقصد؟`
                        : `More than one friend fits that name: ${names}. Which one do you mean?`
                );
            }
            if (receipt?.offerId === null)
                return say(
                    ar
                        ? 'لم أجد صديقاً بهذا الاسم. اختر صديقاً من صفحة البريكات.'
                        : 'I couldn’t find a friend with that name. Choose a friend on the Bricks page.'
                );
            throw new Error('No saved proposal.');
        } catch {
            return say(
                ar
                    ? 'تعذر تجهيز السؤال الآن. لم أرسل شيئاً لصديقك. حاول مرة أخرى.'
                    : 'I couldn’t confirm the question just now. Nothing went to your friend. Please try again.'
            );
        }
    }

    /** True means one queue item was taken or discarded, so check for the next one immediately.
     * A missing DM must not slow down unrelated pairs. Only finish acknowledges a delivered item. */
    async next(): Promise<boolean> {
        if (this.matrix.stopped()) return false;
        const receipt = await this.orbit({ action: 'claim' });
        this.supported = receipt !== null;
        const job = receipt?.job;
        if (this.matrix.stopped()) return false;
        if (!job) return receipt?.more === true;
        if (!job.id || !job.lease || !job.botId || !job.askId || !Object.prototype.hasOwnProperty.call(fallback, job.kind)) return false;
        const attempt = { id: job.id, lease: job.lease };
        if (job.kind !== 'draft') return this.post(job, attempt);
        const { question } = job;
        if (!question) return false;
        // Written beside the queue, so nobody else's card waits for it. One already being written, or one over
        // the cap, stays leased and comes back when the lease ends.
        if (!this.writing.has(job.askId) && this.writing.size < DRAFTS_AT_ONCE) {
            const work = this.write({ ...job, question }, attempt)
                // Orbit keeps the delivery, and another claim tries again
                .catch(() => undefined)
                .finally(() => this.writing.delete(job.askId));
            this.writing.set(job.askId, work);
        }
        return true;
    }

    /** Ends when the drafts being written now are saved or given up. A stopped process starts no more. */
    async settled(): Promise<void> {
        await Promise.all(this.writing.values());
    }

    private async write(job: Delivery & { question: string }, attempt: Attempt): Promise<void> {
        const preview =
            (job.drafted ? { topic: 'general' as const, words: null } : this.drafts.get(job.askId)) ??
            (await this.matrix.draft(job.botId, job));
        this.drafts.set(job.askId, preview);
        const result = await this.orbit({ action: 'prepare', ...attempt, ...preview }).catch((error: { status?: number }) => {
            if (error?.status !== 400) throw error;
            // A draft Orbit can't take is never sent to it again: the person writes the answer
            const empty: Preview = { topic: 'general', words: null };
            this.drafts.set(job.askId, empty);
            return this.orbit({ action: 'prepare', ...attempt, ...empty });
        });
        this.drafts.delete(job.askId);
        // Orbit checks the live lease, permission, key, Brick and exact calendar scope.
        // A stale job or an approved automatic reply has no draft card to post.
        if (result?.post === true) await this.post(job, attempt);
    }

    private async post(job: Delivery, attempt: Attempt): Promise<boolean> {
        // Even without an address, the person can act on the saved preview under Needs you.
        // Releasing an unacknowledged notice to the lease allows delivery when a DM later opens.
        if (this.matrix.stopped()) return false;
        if (!job.matrixUserId) return true;
        const content = {
            msgtype: job.kind === 'waiting' || job.kind === 'offer' ? 'm.notice' : 'm.text',
            body: fallback[job.kind][job.locale === 'ar' ? 1 : 0],
            'universe.friend_ask': { id: job.askId, kind: job.kind },
        };
        // A lost response or a fresh worker uses exactly the same transaction, even on a
        // new lease. https://spec.matrix.org/latest/client-server-api/#transaction-identifiers
        const eventId = await this.matrix.send({ ...job, matrixUserId: job.matrixUserId }, content, `friend-ask-${job.id}`);
        if (!eventId) return true;
        return (await this.orbit({ action: 'finish', ...attempt, eventId }))?.ok === true;
    }

    /** Orbit retains unacknowledged work. On a lost response or a restart, its lease expires and another worker can resume. */
    wake(): void {
        if (this.busy || this.matrix.stopped()) return;
        this.busy = true;
        const drain = async () => {
            while (await this.next()) {
                // Drain outstanding work before sleeping again.
            }
        };
        void drain()
            .catch(() => undefined)
            .finally(() => {
                this.busy = false;
            });
    }
}

// As with the Matrix application service, one per bot server process. The only state
// local to this process is the poll in progress. Nothing pending is kept on the worker.
let active: FriendAskRunner | undefined;
export function startFriendAsks(matrix: Matrix): void {
    const { ADMIN_API_URL, BOT_SERVICE_TOKEN } = process.env;
    if (!ADMIN_API_URL || !BOT_SERVICE_TOKEN || matrix.stopped()) return;
    const runner = new FriendAskRunner((op) => orbitFor(ADMIN_API_URL, BOT_SERVICE_TOKEN)(op), matrix);
    active = runner;
    const tick = () => {
        if (active !== runner || matrix.stopped()) {
            if (active === runner) active = undefined;
            return;
        }
        runner.wake();
        setTimeout(tick, POLL_MS).unref();
    };
    tick();
}

export async function friendTurnFor(turn: DirectTurn): Promise<FriendTurn | undefined> {
    return (await active?.turn(turn)) ?? undefined;
}

export function offerFromOwner(turn: FriendTurn, text: string) {
    return active?.offer(turn, text);
}
