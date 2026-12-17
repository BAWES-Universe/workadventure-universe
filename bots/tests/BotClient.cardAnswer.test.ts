/**
 * A pick on a question card goes to the bot as what the person said (game #1661), but only if Orbit still lets them chat
 * with the bot: the owner may have limited it since the card was shown.
 */
import { describe, expect, it, vi } from 'vitest';
import { BotClient } from '../client/BotClient';

function setup(verdict: { allowed: boolean; kind: string; line?: string }, options: { inBubble?: boolean; meeting?: boolean } = {}) {
    const bot = new BotClient({
        botId: 'abc',
        name: 'Echo',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
    });
    const onChatMessage = vi.fn(async () => undefined);
    const carryOnAfterApproval = vi.fn(() => true);
    const check = vi.fn(async () => verdict);
    const sendChatMessage = vi.fn();
    const internals = bot as unknown as Record<string, any>;
    internals.behavior = { onChatMessage, carryOnAfterApproval, getPersonForAccess: () => ({ signedIn: true, identifier: 'u1' }) };
    internals.spaces = new Map([['space-1', 'room_9']]);
    internals.accessGate = { check };
    internals.inBubble = () => options.inBubble ?? true;
    internals.isMeetingSpace = () => options.meeting ?? false;
    internals.sendChatMessage = sendChatMessage;
    return { bot, onChatMessage, carryOnAfterApproval, check, sendChatMessage };
}

describe('answerFromCard', () => {
    it('hands the pick to the bot when the person may chat with it', async () => {
        const s = setup({ allowed: true, kind: 'allowed' });
        expect(await s.bot.answerFromCard('space-1', 7, 'My answer')).toBe(true);
        expect(s.check).toHaveBeenCalledWith('abc', 'chat', expect.anything(), 'Echo');
        expect(s.onChatMessage).toHaveBeenCalledWith('space-1', 'My answer', 7);
    });

    it('does not hand it on, and says the owner\'s line once, when the person may no longer chat', async () => {
        const s = setup({ allowed: false, kind: 'refused', line: 'Only members can chat with Echo.' });
        expect(await s.bot.answerFromCard('space-1', 7, 'My answer')).toBe(false);
        expect(await s.bot.answerFromCard('space-1', 7, 'My answer')).toBe(false);
        expect(s.onChatMessage).not.toHaveBeenCalled();
        expect(s.sendChatMessage).toHaveBeenCalledTimes(1);
        expect(s.sendChatMessage).toHaveBeenCalledWith('space-1', 'Only members can chat with Echo.');
    });

    it('does not hand it on when the check can not be made', async () => {
        const s = setup({ allowed: false, kind: 'cannot_check', line: "I can't check that right now." });
        expect(await s.bot.answerFromCard('space-1', 7, 'x')).toBe(false);
        expect(s.onChatMessage).not.toHaveBeenCalled();
    });

    it('does nothing for a person who left the bubble, or in a meeting room', async () => {
        const left = setup({ allowed: true, kind: 'allowed' }, { inBubble: false });
        expect(await left.bot.answerFromCard('space-1', 7, 'x')).toBe(false);
        const meeting = setup({ allowed: true, kind: 'allowed' }, { meeting: true });
        expect(await meeting.bot.answerFromCard('space-1', 7, 'x')).toBe(false);
        expect(left.onChatMessage).not.toHaveBeenCalled();
        expect(meeting.onChatMessage).not.toHaveBeenCalled();
    });
});

describe('carryOnAfterApproval (#1658)', () => {
    const NOTE = '[The person approved "Fetch Web Content" on the card.] It ran.';

    it('hands the note to the bot as the system\'s line, never as something the person said', async () => {
        const s = setup({ allowed: true, kind: 'allowed' });
        expect(await s.bot.carryOnAfterApproval('space-1', 7, NOTE)).toBe(true);
        expect(s.carryOnAfterApproval).toHaveBeenCalledWith('space-1', 7, NOTE);
        expect(s.onChatMessage).not.toHaveBeenCalled();
    });

    it('does nothing for a person who left the bubble, in a meeting room, or who may no longer chat with the bot', async () => {
        for (const s of [setup({ allowed: true, kind: 'allowed' }, { inBubble: false }), setup({ allowed: true, kind: 'allowed' }, { meeting: true }), setup({ allowed: false, kind: 'refused', line: 'Only members can chat with Echo.' })]) {
            expect(await s.bot.carryOnAfterApproval('space-1', 7, NOTE)).toBe(false);
            expect(s.carryOnAfterApproval).not.toHaveBeenCalled();
        }
    });

    it('asks Orbit nothing for a person who is not in the bubble at the start (the first check, on its own)', async () => {
        const s = setup({ allowed: true, kind: 'allowed' });
        (s.bot as any).inBubble = () => false;
        expect(await s.bot.carryOnAfterApproval('space-1', 7, NOTE)).toBe(false);
        expect(s.check).not.toHaveBeenCalled();
    });

    it('does nothing for a person who left the bubble while the owner\'s limits were being read (the second check, on its own)', async () => {
        const s = setup({ allowed: true, kind: 'allowed' });
        const answers = [true, false];
        (s.bot as any).inBubble = () => answers.shift() ?? false;
        expect(await s.bot.carryOnAfterApproval('space-1', 7, NOTE)).toBe(false);
        expect(s.check).toHaveBeenCalledTimes(1);
        expect(s.carryOnAfterApproval).not.toHaveBeenCalled();
    });
});
