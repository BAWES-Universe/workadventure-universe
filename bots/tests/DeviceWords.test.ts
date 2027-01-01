/**
 * What the link screen says about a linked device, held on the bot server with stand-in Apps: "Paying and deleting still need
 * your phone", with sending asked about too, whatever the App's own setting says. A device turn runs the Brick's ordinary reply
 * path, so this drives that path as such a turn leaves it: spoken, in the owner's own chat, over one link. The gate, the
 * approvals and the question said aloud are the real ones. Nothing is sent, paid for or bought.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { FakeOrbit } from '../mcp/__tests__/FakeOrbit';
import { ToolApprovals } from '../mcp/ToolApprovals';
import { ToolGate } from '../mcp/ToolGate';
import type { ToolServerEntry } from '../mcp/MCPConnector';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

const BOT = 'b1';
const ROOM = '!dm:matrix.test';
const PLAYER = -1;
const LINK = 'd1:1';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };
const ENTRY: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: 'Gmail', readyMade: true, title: 'Do it' };

type Call = { toolName: string; title: string; args: Record<string, unknown> };
const SEND: Call = { toolName: 'GMAIL_SEND_EMAIL', title: 'Send email', args: { recipient_email: 'ali@example.com', subject: 'Lunch at one' } };
const PAY: Call = { toolName: 'BANK_CREATE_TRANSFER', title: 'Create transfer', args: { to: 'Ali', amount: 500, currency: 'KWD' } };
const DELETE: Call = { toolName: 'GMAIL_DELETE_MESSAGE', title: 'Delete message', args: { message_id: 'm1' } };
/** It can be brought back, and it still is a delete. */
const TRASH: Call = { toolName: 'GMAIL_MOVE_TO_TRASH', title: 'Move to trash', args: { message_id: 'm1' } };

const RIGHT_AWAY = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' } as const;

/** A device turn's call of a stand-in App, with every setting of the App on Right away. */
function device(call: Call, options: { allowed?: boolean } = {}) {
    const orbit = new FakeOrbit();
    const clock = { now: 10_000 };
    const run = vi.fn(async () => [{ type: 'text', text: 'Done' }]);
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: { send: async () => '$card1', say: async () => undefined },
        nearby: { card: async () => undefined, reply: async () => undefined, say: async () => undefined, write: async () => null },
        gate: { decide: async () => ({ kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' }) } as never,
        tools: { find: async () => ENTRY, run },
        followUp: async () => undefined,
        now: () => clock.now,
    });
    const memory = {
        userUuid: SARA.uuid,
        playerName: 'Sara',
        isGuest: false,
        dmRoomId: ROOM,
        dmSpoken: true,
        dmInCall: true,
        dmVia: LINK,
        conversationHistory: [{ sender: 'person', message: 'do it', timestamp: Date.now() }],
    };
    const service = new AIService({ getMemory: () => memory, lastPersonLine: () => ({ message: 'do it' }) } as never, null!, '');
    service['toolGate'] = new ToolGate(
        {
            read: async () => ({
                kind: 'tools',
                state: 'checked',
                policyRevision: 4,
                settings: RIGHT_AWAY,
                tools: new Map([[call.toolName, { confirmed: true, heading: 'deletesOrSends', fingerprint: 'fp-1', setting: 'rightAway' }]]),
            }),
        } as never,
        {
            check: async () =>
                options.allowed === false ? { allowed: false, kind: 'refused', code: 'not_allowed', line: 'You cannot do that here.' } : { allowed: true, kind: 'allowed' },
        } as never,
        { canManageBotTools: async () => true }
    );
    service.useApprovals(approvals);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const ask = async () => {
        const servers = new Map([[call.toolName, { ...ENTRY, title: call.title }]]);
        const results = await service['executeToolCalls'](
            [{ id: 'c1', name: call.toolName, arguments: JSON.stringify(call.args) }],
            undefined, undefined, servers as never, SARA.uuid, undefined, BOT, PLAYER,
            undefined, undefined, false, undefined, undefined, undefined, false, false, false, undefined, 'dm'
        );
        await settle();
        return results;
    };
    /** The question is played on the device, and then they say yes into it. */
    const sayYes = async () => {
        const question = approvals.spokenQuestion(BOT, ROOM, SARA)!;
        approvals.questionHeard(BOT, ROOM, SARA, question);
        clock.now += 1_000;
        const verdict = await approvals.spokenAnswer(BOT, ROOM, SARA, 'yes', { startedAt: clock.now, via: LINK, speech: 'heard' });
        await settle();
        return verdict;
    };
    const tap = async () => {
        await approvals.handleTap(BOT, ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'decide', option: 'approve' } as never });
        await settle();
    };
    return { approvals, orbit, run, ask, sayYes, tap };
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('on a linked device, with the App set to Right away', () => {
    it('sends nothing before a spoken yes, and once after it', async () => {
        const d = device(SEND);
        await d.ask();
        expect(d.run).not.toHaveBeenCalled();
        expect(d.approvals.spokenQuestion(BOT, ROOM, SARA)).toContain('ali@example.com');
        expect(await d.sayYes()).toBe('yes');
        expect(d.run).toHaveBeenCalledTimes(1);
    });

    it('sends on a tap too', async () => {
        const d = device(SEND);
        await d.ask();
        expect(d.run).not.toHaveBeenCalled();
        await d.tap();
        expect(d.run).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['pays', PAY, 'Tap to pay.'],
        ['deletes for good', DELETE, 'Tap to delete.'],
        ['moves to the bin', TRASH, 'Tap to delete.'],
    ])('never %s on a spoken yes: only on a tap', async (_what, call, line) => {
        const d = device(call);
        await d.ask();
        expect(await d.sayYes()).toEqual({ again: line });
        expect(d.run).not.toHaveBeenCalled();
        await d.tap();
        expect(d.run).toHaveBeenCalledTimes(1);
    });

    // The same check as in chat: what the person may not use there, the device gives them no way to
    it('uses nothing the person may not use, and asks nothing about it', async () => {
        const d = device(SEND, { allowed: false });
        const [result] = await d.ask();
        expect(JSON.stringify(result.result)).toContain('You cannot do that here.');
        expect(d.run).not.toHaveBeenCalled();
        expect(d.approvals.spokenQuestion(BOT, ROOM, SARA)).toBeUndefined();
    });
});
