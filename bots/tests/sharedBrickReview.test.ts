/**
 * Shared Bricks, review findings on game #2373: what a teammate's longer history keeps, what a card shows of a change,
 * and what is read again after a tap.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationMemory } from '../memory/ConversationMemory';
import { PersistentMemory } from '../memory/PersistentMemory';
import { AdminApiService } from '../server/AdminApiService';
import { teamArgsOf, teamCardWords, TEAM_CHANGE_TOOL, instructionsSeen } from '../mcp/TeamCard';

const BOT = 'bot-1';
const PLAYER = -1;
const theirs = { messages: 200 } as never;

const fill = (memory: ConversationMemory, count: number, playerId = PLAYER) => {
    for (let i = 0; i < count; i++) memory.addMessage(BOT, playerId, `line ${i}`, i % 2 ? 'bot' : 'person', 'matrix-dm');
};
const lines = (memory: ConversationMemory, playerId = PLAYER) => memory.getMemory(BOT, playerId)!.conversationHistory;

/** A history of 80 lines, as it comes back after a restart: longer than the Brick's window, with no limits of theirs known yet. */
const restored = (memory: ConversationMemory, playerId = PLAYER) => {
    memory.addMessage(BOT, playerId, 'first', 'person', 'matrix-dm');
    const held = memory.getMemory(BOT, playerId)!;
    held.conversationHistory = Array.from({ length: 80 }, (_, i) => ({ message: `old ${i}`, sender: i % 2 ? ('bot' as const) : ('person' as const), timestamp: 1000 + i, spaceName: 'matrix-dm' }));
    return held;
};

afterEach(() => vi.restoreAllMocks());

describe("a teammate's longer history", () => {
    it('is read from the memory the turn holds', () => {
        const memory = new ConversationMemory();
        vi.spyOn(memory, 'getMemory').mockReturnValue({ replyLimits: theirs } as never);
        expect(memory.windowFor(BOT, PLAYER)).toBe(200);
    });

    it('is not cut by their own line before their limits are known, and a reply trims it once they are not a teammate', () => {
        const memory = new ConversationMemory();
        restored(memory);
        memory.addMessage(BOT, PLAYER, 'hello again', 'person', 'matrix-dm');
        expect(lines(memory)).toHaveLength(80);
        memory.addMessage(BOT, PLAYER, 'hi', 'bot', 'matrix-dm');
        expect(lines(memory)).toHaveLength(50);
    });

    it('keeps its length when the Brick posts on its own', () => {
        const memory = new ConversationMemory();
        restored(memory).replyLimits = theirs;
        memory.addOwnPost(BOT, PLAYER, 'Reminder: post today', 'matrix-dm', 5000, '$a');
        expect(lines(memory)).toHaveLength(81);
    });

    it('is saved, and kept for their return, at its own length', () => {
        const memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(undefined as never);
        memory.setUserUuid(BOT, PLAYER, 'friend-uuid', true);
        const held = restored(memory);
        held.replyLimits = theirs;
        (memory as any).keepForReturn(BOT, 'friend-uuid', held);
        const kept = [...(memory as any).loadedMemoriesByUuid.values()][0];
        expect(kept.conversationHistory).toHaveLength(80);
        // A second copy with a line of its own: the save carries both
        kept.conversationHistory = [...kept.conversationHistory, { message: 'on the map', sender: 'person', timestamp: 9000, spaceName: 'bubble' }];
        expect((memory as any).withEveryLine(BOT, 'friend-uuid', held).conversationHistory).toHaveLength(81);
    });

    it('brings their limits into a chat that already started', () => {
        const memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(undefined as never);
        memory.addMessage(BOT, PLAYER, 'hi', 'person', 'matrix-dm');
        memory.setUserUuid(BOT, 7, 'friend-uuid', true);
        const map = restored(memory, 7);
        map.replyLimits = theirs;
        map.lastUpdated = Date.now() + 1000;
        memory.setUserUuid(BOT, PLAYER, 'friend-uuid', true);
        expect(memory.getMemory(BOT, PLAYER)!.replyLimits).toEqual(theirs);
        expect(memory.windowFor(BOT, PLAYER)).toBe(200);
    });
});

const long = (n: number, letter = 'a') => letter.repeat(n);

describe('what the card of a change shows', () => {
    const base = { brickId: 'b1', brick: 'Social Brick' };

    it('gives a name too long for a heading in the words of its row, whole', () => {
        const name = long(90);
        const words = teamCardWords(TEAM_CHANGE_TOOL, { ...base, remove: [{ uuid: 'u1', name }] })!;
        expect(words.lines[0]).toEqual({ label: '', text: `${name}: Removed now. Their own chat stays theirs to read` });
    });

    it('is refused when a row would be cut, so nobody is added unseen', () => {
        const add = Array.from({ length: 12 }, (_, i) => ({ uuid: `u${i}`, name: long(96), part: 'uses', as: `in ${long(100, 'b')}` }));
        expect(teamArgsOf({ brickId: null, brick: 'New', newBrick: { line: 'Posts', instructions: 'You post.' }, add })).toBeNull();
        expect(teamArgsOf({ brickId: null, brick: 'New', newBrick: { line: 'Posts', instructions: 'You post.' }, add: add.slice(0, 5) })).not.toBeNull();
    });

    it('shows the lines and spaces of instructions that changed only in them', () => {
        const words = teamCardWords(TEAM_CHANGE_TOOL, { ...base, settings: { instructions: { was: 'alpha beta', to: 'alpha\n    beta', seen: instructionsSeen('alpha beta') } } })!;
        expect(words.lines.map((one) => one.text)).toEqual(['"alpha beta"', '"alpha\n    beta"']);
    });
});

describe('after a tap on a change', () => {
    it.each([
        ['new settings', { brickId: 'other', settings: { chatInstructions: 'x' } }, 'other'],
        ['a new holder', { brickId: 'other', takeOver: true }, 'other'],
    ])('reads the Brick again for %s', async (_what, change, told) => {
        const admin = new AdminApiService('http://orbit.local', 'token');
        vi.spyOn(admin as any, 'brickCall').mockResolvedValue({ data: {} });
        const saved = vi.fn();
        admin.onBrickSaved = saved;
        await admin.changeTeam('bot-1', 'u', change);
        expect(saved).toHaveBeenCalledWith(told);
    });

    it('reads nothing again for an invite', async () => {
        const admin = new AdminApiService('http://orbit.local', 'token');
        vi.spyOn(admin as any, 'brickCall').mockResolvedValue({ data: {} });
        admin.onBrickSaved = vi.fn();
        await admin.changeTeam('bot-1', 'u', { brickId: 'other', invite: { people: [] } });
        expect(admin.onBrickSaved).not.toHaveBeenCalled();
    });
});
