/**
 * Player numbers are each room's own, and a call reaches a bot from any room. A connection knows each person by a number
 * that is theirs, and lets go of it when it ends.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BotClient } from '../client/BotClient';
import { ConversationMemory } from '../memory/ConversationMemory';
import { IdleBehavior } from '../behaviors/IdleBehavior';
import { callSpaceName } from '../../libs/shared-utils/src/Space/callSpaceName';

const WORLD_SPACE = 'allWorldUser';
const ROOM = 'http://play.example.test/_/global/maps.example.test/lobby.tmj';
const OTHER_ROOM = 'http://play.example.test/_/global/maps.example.test/office.tmj';

function bot(callOnly: boolean) {
    const client = new BotClient({
        botId: 'b1',
        name: 'Nora',
        roomUrl: ROOM,
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
        callOnly,
    });
    const behavior = new IdleBehavior({ type: 'idle' } as never);
    const memory = new ConversationMemory();
    behavior.setConversationMemory(memory);
    client.setBehavior(behavior);
    const internals = client as unknown as {
        personNumber(spaceUserId: string): number;
        conversationMemoryOf?: never;
    };
    return { client, behavior, memory, number: (spaceUserId: string) => internals.personNumber(spaceUserId) };
}

const kept = (behavior: IdleBehavior) => (behavior as unknown as { conversationMemory: ConversationMemory }).conversationMemory;

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('BotClient: the number a connection knows a person by', () => {
    it('gives callers from two other rooms their own, however their numbers match', () => {
        const first = bot(true);
        const second = bot(true);
        const anna = first.number(`${ROOM}_7`);
        const ben = second.number(`${OTHER_ROOM}_7`);
        const cara = second.number(`${OTHER_ROOM}x_7`);

        expect(anna).toBe(7);
        expect(ben).not.toBe(7);
        expect(cara).not.toBe(ben);
        expect(second.number(`${OTHER_ROOM}_7`)).toBe(ben);
        first.client.disconnect();
        second.client.disconnect();
    });

    it('lets go of its numbers when it ends, and writes nothing more to the shared memory', () => {
        const one = bot(false);
        const anna = one.number(`${ROOM}_7`);
        one.memory.addMessage('b1', anna, 'my door code is 4711', 'person');
        Object.defineProperty(one.client, 'getBotId', { value: () => 'b1' });
        one.behavior.setBot(one.client);

        one.client.disconnect();

        expect(one.memory.getMemory('b1', anna)).toBeNull();
        expect(kept(one.behavior)).not.toBe(one.memory);
    });

    it('keeps a number another connection of the bot still holds: a call from the same room', () => {
        const home = bot(false);
        const call = bot(true);
        home.behavior.setBot(home.client);
        call.behavior.setBot(call.client);
        call.behavior.setConversationMemory(home.memory);
        home.number(`${ROOM}_7`);
        call.number(`${ROOM}_7`);
        home.memory.addMessage('b1', 7, 'hello', 'person');

        call.client.disconnect();
        expect(home.memory.getMemory('b1', 7)).not.toBeNull();

        home.client.disconnect();
        expect(home.memory.getMemory('b1', 7)).toBeNull();
    });

    const leaves = (client: BotClient, spaceName: string, spaceUserId: string) =>
        (client as unknown as { handleSubMessage(message: unknown): Promise<void> }).handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName, spaceUserId } });
    const held = (client: BotClient) => (client as unknown as { heldNumbers: Set<number> }).heldNumbers;

    it('keeps nothing for the number of someone who left the world, and does not take it again for later word of them', async () => {
        const one = bot(false);
        Object.defineProperty(one.client, 'getBotId', { value: () => 'b1' });
        one.behavior.setBot(one.client);
        vi.spyOn(one.behavior, 'onSpaceUserLeft').mockImplementation(() => undefined);
        const anna = one.number(`${ROOM}_7`);
        one.number(`${ROOM}_8`);
        one.memory.addMessage('b1', anna, 'my door code is 4711', 'person');

        await leaves(one.client, 'a-bubble', `${ROOM}_7`);
        expect(held(one.client)).toEqual(new Set([7, 8]));
        await leaves(one.client, WORLD_SPACE, `${ROOM}_7`);
        expect(held(one.client)).toEqual(new Set([8]));
        expect(one.memory.getMemory('b1', anna)).toBeNull();
        await leaves(one.client, 'a-bubble', `${ROOM}_7`);
        expect(held(one.client)).toEqual(new Set([8]));
        expect(kept(one.behavior)).toBe(one.memory);
        one.client.disconnect();
    });

    it('keeps what is under a number another connection still holds when the person leaves the world', async () => {
        const home = bot(false);
        const call = bot(true);
        home.behavior.setBot(home.client);
        vi.spyOn(home.behavior, 'onSpaceUserLeft').mockImplementation(() => undefined);
        home.number(`${ROOM}_7`);
        call.number(`${ROOM}_7`);
        home.memory.addMessage('b1', 7, 'hello', 'person');

        await leaves(home.client, WORLD_SPACE, `${ROOM}_7`);
        expect(home.memory.getMemory('b1', 7)).not.toBeNull();

        call.behavior.setBot(call.client);
        call.behavior.setConversationMemory(home.memory);
        call.client.disconnect();
        expect(home.memory.getMemory('b1', 7)).toBeNull();
        home.client.disconnect();
    });

    it('lets a behaviour that was replaced by a live edit go too', () => {
        const one = bot(false);
        one.behavior.setBot(one.client);
        const next = new IdleBehavior({ type: 'idle' } as never);
        next.setConversationMemory(one.memory);
        next.setBot(one.client);
        one.client.setBehavior(next);

        one.client.disconnect();

        expect(kept(one.behavior)).not.toBe(one.memory);
        expect(kept(next)).not.toBe(one.memory);
    });

    it('holds no number after it ended, so the next connection can let go of it', () => {
        const gone = bot(false);
        gone.client.disconnect();
        gone.number(`${ROOM}_7`);

        const next = bot(false);
        next.behavior.setBot(next.client);
        next.number(`${ROOM}_7`);
        next.memory.addMessage('b1', 7, 'hello', 'person');
        next.client.disconnect();

        expect(next.memory.getMemory('b1', 7)).toBeNull();
    });

    it('tells every replaced behaviour that the connection ended, however many edits there were', () => {
        const one = bot(false);
        one.behavior.setBot(one.client);
        for (let edit = 0; edit < 8; edit++) {
            const next = new IdleBehavior({ type: 'idle' } as never);
            next.setConversationMemory(one.memory);
            next.setBot(one.client);
            one.client.setBehavior(next);
        }

        one.client.disconnect();

        expect(kept(one.behavior)).not.toBe(one.memory);
    });

    it('knows a caller from another room by one number while their leaving ends the call', async () => {
        const call = bot(true);
        const space = callSpaceName({ botId: 'b1', callerUuid: 'uuid-1', callId: 'c1' });
        const anna = call.number(`${OTHER_ROOM}_7`);
        const left = vi.spyOn(call.behavior, 'onSpaceUserLeft').mockImplementation(() => undefined);
        call.client.onCallOver = () => call.client.disconnect();
        const internals = call.client as unknown as { handleSubMessage(message: unknown): Promise<void> };

        await internals.handleSubMessage({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: space, spaceUserId: `${OTHER_ROOM}_7` } });

        expect(left).toHaveBeenCalledWith(space, anna);
    });
});
