/** What the review tools answered reaches the chat as cards: at once while the Brick works, and after its words once it is done. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearReviewStops, markReviewStopped, rememberReviewSource, reviewStopped, type ReviewCardUpdate, type ReviewNews } from '../ai/ReviewCards';
import { parseReviewCard } from '../../libs/shared-utils/src/ReviewCard';
import type { ReviewView } from '../ai/FileReviewTypes';
// Loaded up front, so the first test is not timed on loading it
import '../server/DmReplyService';
import '../memory/ConversationMemory';

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const person = { matrixUserId: '@alice:matrix.test', uuid: 'uuid-alice', name: 'Alice', isGuest: false };

type Chunk = Record<string, unknown>;

async function service(stream: () => AsyncGenerator<Chunk>, extra: Record<string, unknown> = {}) {
    const { DmReplyService } = await import('../server/DmReplyService');
    const { ConversationMemory } = await import('../memory/ConversationMemory');
    const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
    Object.assign(dm, {
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set([BOT]),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p' }),
        shouldShowToolCalls: async () => true,
        aiService: { generateBotResponseStream: vi.fn(stream), botLimitsFor: () => ({ fileTextChars: 2_000_000 }), readCharsFor: () => 50_000 },
        conversationMemory: new ConversationMemory(),
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
        ...extra,
    });
    return dm;
}

const view = (over: Partial<ReviewView> = {}): ReviewView => ({
    id: 'rev-1',
    title: 'Review pack.zip',
    file: { ref: 'f12', name: 'pack.zip', bytes: 100 },
    status: 'running',
    stopReason: null,
    found: 2,
    readHere: 2,
    reviewed: 1,
    notYet: ['b.pdf'],
    cantRead: [],
    findings: 0,
    items: [{ name: 'a.pdf', state: 'reviewed', reason: null, note: 'Checked', findings: 0, problems: [] }],
    ...over,
});

const news = (reviewNews: ReviewNews): Chunk => ({ content: '', done: false, reviewNews });
const finished = view({ status: 'finished', reviewed: 2, notYet: [] });

async function reply(stream: () => AsyncGenerator<Chunk>) {
    const dm = await service(stream);
    const shown: string[] = [];
    const out = await (dm as any).replyNow(BOT, person, 'check these', [], {
        roomId: '!room',
        onInterimMessage: async () => void shown.push('words'),
        onReviewCard: async (update: ReviewCardUpdate) => void shown.push(`${update.card.card}:${update.card.state}${update.card.ask ? ':ask' : ''}`),
    });
    return { out, shown };
}

const items = [{ name: 'a.pdf', state: 'reviewed' as const, reason: null, note: 'Checked', findings: 0, problems: [] }];

afterEach(() => clearReviewStops(BOT, person.uuid));

describe('the review cards of a direct-message reply', () => {
    it('shows how far it is at once, and keeps the finished card and notes for after the words', async () => {
        const { out, shown } = await reply(async function* () {
            yield news({ kind: 'start', review: view({ reviewed: 0 }) });
            yield { content: 'I found 2 files.', done: false };
            yield { content: '', done: false, reset: true };
            yield news({ kind: 'note', review: view() });
            yield news({ kind: 'end', review: finished });
            yield { content: 'Done.', done: true };
        });
        expect(shown).toEqual(['progress:running', 'words', 'progress:running', 'progress:finished']);
        expect(out.reviewDone.cards.map((update: ReviewCardUpdate) => update.card.card)).toEqual(['finished']);
        expect(out.reviewDone.notes).toEqual([expect.stringContaining('# pack.zip')]);
    });

    it('names on the card the message the reviewed file came in', async () => {
        rememberReviewSource(BOT, 'f12', '$pack');
        const { out } = await reply(async function* () {
            yield news({ kind: 'end', review: finished });
            yield { content: 'Done.', done: true };
        });
        const card = out.reviewDone.cards[0].card;
        expect(card.file.eventId).toBe('$pack');
        expect(parseReviewCard(JSON.parse(JSON.stringify(card)))?.file.eventId).toBe('$pack');
        expect(parseReviewCard({ ...card, file: { ...card.file, eventId: 'not an id' } })?.file).not.toHaveProperty('eventId');
    });

    it('leaves no card working when the reply fails part-way', async () => {
        const { shown } = await reply(async function* () {
            yield news({ kind: 'note', review: view() });
            throw new Error('provider down');
        });
        expect(shown.at(-1)).toBe('progress:stopped:ask');
    });

    it('shows a review stopped by a tap as stopped, whatever was still on its way', async () => {
        const { shown } = await reply(async function* () {
            yield news({ kind: 'note', review: view() });
            markReviewStopped(BOT, person.uuid, ['f12']);
            yield news({ kind: 'note', review: view({ reviewed: 2 }) });
            yield { content: 'Stopped.', done: true };
        });
        expect(shown).toEqual(['progress:running', 'progress:stopped:ask']);
    });

    it('closes a review that has nothing left when the model never called finish', async () => {
        const endFileReview = vi.fn(async () => ({ ok: true, review: view({ status: 'finished', reviewed: 2, notYet: [], items }) }));
        const dm = await service(
            async function* () {
                yield news({ kind: 'note', review: view({ reviewed: 2, notYet: [] }) });
                yield { content: 'That is all of them.', done: true };
            },
            { adminApiService: { endFileReview } }
        );
        const out = await (dm as any).replyNow(BOT, person, 'check these', [], { roomId: '!room', onReviewCard: async () => undefined });
        await vi.waitFor(() => expect(endFileReview).toHaveBeenCalledWith(BOT, person.uuid, 'rev-1', undefined, '!room'));
        expect(out.reviewDone.cards.map((update: ReviewCardUpdate) => update.card.card)).toEqual(['finished']);
    });

    it('still delivers a finished review and its notes when the words after it fail', async () => {
        const shown: string[] = [];
        const notes: string[] = [];
        const dm = await service(async function* () {
            yield news({ kind: 'note', review: view() });
            yield news({ kind: 'end', review: finished });
            throw new Error('provider down');
        });
        const out = await (dm as any).replyNow(BOT, person, 'check these', [], {
            roomId: '!room',
            onReviewCard: async (update: ReviewCardUpdate) => void shown.push(`${update.card.card}:${update.card.state}`),
            onReviewNotes: async (text: string) => void notes.push(text),
        });
        expect(out.failed).toBe(true);
        expect(shown.at(-1)).toBe('finished:finished');
        expect(notes).toHaveLength(1);
    });
});

describe('words from before and after a Stop', () => {
    it('are not answered together, so "Continue review" is not held to the older words', async () => {
        const answered: Array<{ text: string; stopped: boolean }> = [];
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        const dm = await service(
            async function* () {
                yield { content: '', done: true };
            },
            {
                queues: new Map(),
                waiting: new Map(),
                replyNow: vi.fn(async (_bot: string, _person: unknown, text: string) => {
                    if (!answered.length) {
                        answered.push({ text, stopped: false });
                        await held;
                    } else answered.push({ text, stopped: reviewStopped(BOT, person.uuid, 'rev-1') });
                    return { text: 'ok', media: [] };
                }),
            }
        );
        const first = dm.reply(BOT, person, 'check these');
        const older = dm.reply(BOT, person, 'and the totals');
        markReviewStopped(BOT, person.uuid, ['rev-1']);
        const newer = dm.reply(BOT, person, 'Continue review');
        release();
        await Promise.all([first, older, newer]);
        expect(answered.slice(1)).toEqual([
            { text: 'and the totals', stopped: true },
            { text: 'Continue review', stopped: false },
        ]);
    });
});
