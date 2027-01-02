/** One "Start a new job?" is one paid job: the spoken yes and the card's button start it under the same key (the review of 24 Dec). */
import { describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { rememberNewJobCard } from '../ai/ComputerRequest';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));

const ROOM = '!dm:matrix.test';

/** One turn of their direct chat, as DmReplyService sets it up for a yes or a tap on the card. */
async function turn(eventId: string, title: string, room = ROOM) {
    const started: Array<{ title: string; startKey: string }> = [];
    const memory = {
        userUuid: 'uuid-sara',
        dmRoomId: room,
        dmEventId: eventId,
        dmEventTs: Date.now(),
        newJobAsked: { title },
        computerConfirmations: { nextStart: () => 0, add: vi.fn(), say: vi.fn() },
    };
    const service = new AIService({ getMemory: () => memory } as never, null!, '');
    Object.assign(service, { ownBricks: new Set(['b1']) });
    const admin = {
        startComputerJob: vi.fn(async (_bot: string, _user: string, ask: { title: string; startKey: string }) => {
            started.push(ask);
            return { ok: true, job: { id: 'j1', status: 'running', queuedFor: null }, restoredFrom: null };
        }),
    };
    await service['runComputerToolCall']({ job: title, details: title }, { adminApiService: admin as never, botId: 'b1', playerId: 7, taken: title });
    return started[0].startKey;
}

describe('a yes and a tap on the same “Start a new job?”', () => {
    it('start it under one key, so it is one job', async () => {
        rememberNewJobCard(ROOM, 'Find flights');
        const spoken = await turn('$spoken', 'Find flights');
        const tapped = await turn('$tap', 'Find flights');
        expect(tapped).toBe(spoken);
    });

    it('a new card for the same words is a new job', async () => {
        rememberNewJobCard(ROOM, 'Check prices');
        const first = await turn('$d', 'Check prices');
        rememberNewJobCard(ROOM, 'Check prices');
        expect(await turn('$e', 'Check prices')).not.toBe(first);
    });

    it('does not share a key with another job, or another chat', async () => {
        for (const title of ['Book the hotel', 'Book the taxi']) rememberNewJobCard(ROOM, title);
        rememberNewJobCard('!other:matrix.test', 'Book the hotel');
        const one = await turn('$a', 'Book the hotel');
        expect(await turn('$b', 'Book the taxi')).not.toBe(one);
        expect(await turn('$c', 'Book the hotel', '!other:matrix.test')).not.toBe(one);
    });
});
