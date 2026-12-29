import { draftFor, type Availability, type Preview } from './FriendAskDraft';
import { proposalFor, type DirectTurn, type Proposal, type ReadEvent } from './FriendAskTool';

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
    availability?: Availability;
};
type Attempt = Pick<Delivery, 'id' | 'lease'>;
export type Operation = Proposal | { action: 'claim' } | (Attempt & { action: 'prepare' } & Preview) | (Attempt & { action: 'finish'; eventId: string });
type Receipt = { more?: boolean; job?: Delivery | null; offerId?: string | null; post?: boolean; ok?: boolean };
type Orbit = (operation: Operation) => Promise<Receipt | null>;
type Matrix = {
    stopped: () => boolean;
    read: ReadEvent;
    send: (job: Delivery & { matrixUserId: string }, content: Record<string, unknown>, txn: string) => Promise<string | undefined>;
};

// Same cadence as a pending approval under https://www.rfc-editor.org/rfc/rfc8628#section-3.5.
// Bound an individual Orbit request to one poll period. Never run overlapping polls here.
const POLL_MS = 5_000;

export function orbitFor(base: string, token: string, transport = fetch): Orbit {
    const url = new URL(base);
    url.search = url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '') + '/api/brick-friends/runner';
    return async (operation) => {
        const response = await transport(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            redirect: 'error',
            signal: AbortSignal.timeout(POLL_MS),
            body: JSON.stringify(operation),
        });
        // Older Orbit. No new UI or warning, and normal DMs continue.
        if (response.status === 404 || response.status === 405) return null;
        if (!response.ok) throw new Error('Orbit could not confirm the request.');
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

    constructor(
        private readonly orbit: Orbit,
        private readonly matrix: Matrix
    ) {}

    async offer(turn: DirectTurn) {
        if (this.matrix.stopped()) return;
        const ar = /\p{Script=Arabic}/u.test(turn.text);
        try {
            const proposal = await proposalFor(turn, this.matrix.read);
            if (!proposal || this.matrix.stopped()) return;
            // The Matrix event id is the operation key. Repeat the identical proposal after
            // a lost response, never a fresh one (https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2).
            const receipt = await this.orbit(proposal).catch(() => this.orbit(proposal));
            if (!receipt) return;
            if (receipt.offerId === null) {
                return {
                    text: ar
                        ? 'لم أجد صديقاً واحداً بهذا الاسم. اختر صديقاً من صفحة البريكات.'
                        : 'I couldn’t find one friend with that name. Choose a friend on the Bricks page.',
                    media: [],
                };
            }
            if (!receipt.offerId) throw new Error('No saved proposal.');
            this.wake();
            // Orbit owns the owed card. Suppress the ordinary model response (and its history).
            return { text: '', media: [], answeredTogether: true };
        } catch {
            return {
                text: ar
                    ? 'تعذر تجهيز السؤال الآن. لم أرسل شيئاً لصديقك. حاول مرة أخرى.'
                    : 'I couldn’t confirm the question just now. Nothing went to your friend. Please try again.',
                media: [],
            };
        }
    }

    /** True means one queue item was taken or discarded, so check for the next one immediately.
     * A missing DM must not slow down unrelated pairs. Only finish acknowledges a delivered item. */
    async next(): Promise<boolean> {
        if (this.matrix.stopped()) return false;
        const receipt = await this.orbit({ action: 'claim' });
        const job = receipt?.job;
        if (this.matrix.stopped()) return false;
        if (!job) return receipt?.more === true;
        if (!job.id || !job.lease || !job.botId || !job.askId || !Object.prototype.hasOwnProperty.call(fallback, job.kind)) return false;
        const attempt = { id: job.id, lease: job.lease };
        if (job.kind === 'draft') {
            if (!job.question) return false;
            const preview = draftFor({ ...job, question: job.question });
            const result = await this.orbit({ action: 'prepare', ...attempt, ...preview });
            // Orbit checks the live lease, permission, key, Brick and exact calendar scope.
            // A stale job or an approved automatic reply has no draft card to post.
            if (result?.post !== true) return result?.post === false;
        }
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

export function offerFromOwner(turn: DirectTurn) {
    return active?.offer(turn);
}
