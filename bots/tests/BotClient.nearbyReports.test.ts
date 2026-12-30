/**
 * A note to the Universe team sent from nearby chat (30 Dec 2026): the reply is read by everyone there, so its receipt
 * (the line, the sheet, the take-back key) goes as the reply ends to the person it answers, and to nobody else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotClient } from '../client/BotClient';
import type { BrickNote } from '../ai/BrickTools';
import { BRICK_REPORTS_KEY, BRICK_REPORT_UNCONFIRMED_KEY } from '../ai/ReportTools';

const SPACE = 'bubble-space';
const ME = 'room-1_12';
const KHALID = { spaceUserId: 'room-1_7', uuid: 'uuid-khalid', name: 'Khalid', tags: [] };
const SARA = { spaceUserId: 'room-1_9', uuid: 'uuid-sara', name: 'Sara', tags: [] };
const REPLY = 'bot-bot-test-player-7-one';
const note: BrickNote = { kind: 'report', id: 'n1', key: 'k1', noteKind: 'problem', area: 'pages', title: 'Failed: Pages', failure: 'failed', retried: false, sentAt: Date.UTC(2026, 11, 30, 7), ref: 'r1' };

interface Sent {
    message: { $case: string; publicEvent?: { spaceEvent: unknown }; privateEvent?: { receiverUserId: string; spaceEvent: { event: { $case: string; botAsk: { kind: string; id: string; body: string } } } } };
}

async function setup() {
    const bot = new BotClient({
        botId: 'bot-test',
        name: 'Midas',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
    });
    const send = vi.fn((_message: Sent) => true);
    Object.assign(bot as unknown as { send: unknown }, { send });
    const internals = bot as unknown as { spaces: Map<string, string>; userId: number };
    internals.spaces.set(SPACE, ME);
    internals.userId = 12;
    const receive = (message: unknown) => (bot as unknown as { handleSubMessage(m: unknown): Promise<void> }).handleSubMessage(message);
    await receive({ $case: 'initSpaceUsersMessage', initSpaceUsersMessage: { spaceName: SPACE, users: [KHALID, SARA] } });
    const leave = (spaceUserId: string) => receive({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: SPACE, spaceUserId } });
    const confirm = vi.fn(async () => undefined);
    const receipts = () => send.mock.calls.map(([sent]) => sent.message).filter((message) => JSON.stringify(message).includes('universe.brick_report'));
    return { bot, send, confirm, receipts, leave };
}

describe('BotClient: the receipt of a note sent from nearby chat', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('goes to the person alone when the reply ends, and Orbit is told it arrived', async () => {
        const { bot, confirm, receipts } = await setup();
        const held = bot.replyReports(SPACE, 7, confirm);
        held.notes.push(note);
        bot.sendStreamMessage(SPACE, REPLY, 'I sent it', false);
        bot.sendStreamMessage(SPACE, REPLY, '', false, undefined, false, undefined, false, '{"steps":[]}');
        expect(receipts()).toEqual([]);

        bot.sendStreamMessage(SPACE, REPLY, '', true, 'I sent it to the Universe team.');

        const sent = receipts();
        expect(sent).toHaveLength(1);
        const raw = JSON.stringify(sent[0]);
        expect(raw).toContain(KHALID.spaceUserId);
        expect(raw).not.toContain(SARA.spaceUserId);
        expect(sent[0].$case).not.toBe('publicEvent');
        expect(raw).toContain(BRICK_REPORTS_KEY);
        expect(raw).toContain('k1');
        expect(confirm).toHaveBeenCalledWith(['n1']);

        // Once: the next reply to them carries nothing of it
        bot.sendStreamMessage(SPACE, 'bot-bot-test-player-7-two', '', true, 'Anything else?');
        expect(receipts()).toHaveLength(1);
    });

    it('waits for the reply to its own person, and also goes under a reply that ended in an error', async () => {
        const { bot, confirm, receipts } = await setup();
        bot.replyReports(SPACE, 7, confirm).notes.push(note);

        bot.sendStreamMessage(SPACE, 'bot-bot-test-player-9-one', '', true, 'Hello Sara');
        expect(receipts()).toEqual([]);

        bot.sendStreamMessage(SPACE, REPLY, '', false, '', true, 'Something went wrong');
        expect(receipts()).toHaveLength(1);
    });

    it('says a note may not have gone, never that it was sent', async () => {
        const { bot, confirm, receipts } = await setup();
        bot.replyReports(SPACE, 7, confirm).notes.push({ kind: 'report_unconfirmed' });

        bot.sendStreamMessage(SPACE, REPLY, '', true, 'I could not tell whether it went.');

        const raw = JSON.stringify(receipts());
        expect(raw).toContain(BRICK_REPORT_UNCONFIRMED_KEY);
        expect(raw).not.toContain(`"${BRICK_REPORTS_KEY}\\`);
        expect(confirm).not.toHaveBeenCalled();
    });

    it('is not confirmed when the person has left, so Orbit withdraws the note', async () => {
        const { bot, confirm, receipts, leave } = await setup();
        bot.replyReports(SPACE, 7, confirm).notes.push(note);

        await leave(KHALID.spaceUserId);
        bot.sendStreamMessage(SPACE, REPLY, '', true, 'I sent it.');

        expect(receipts()).toEqual([]);
        expect(confirm).not.toHaveBeenCalled();
    });
});
