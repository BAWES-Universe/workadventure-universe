/**
 * Player numbers are each room's own, and a call reaches a bot from any room. A connection knows each person by a number
 * that is theirs, and lets go of it when it ends.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BotClient } from '../client/BotClient';
import { ConversationMemory } from '../memory/ConversationMemory';
import { PersistentMemory } from '../memory/PersistentMemory';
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

    const BUBBLE = 'a-bubble';
    const told = (client: BotClient, message: unknown) => (client as unknown as { handleSubMessage(message: unknown): Promise<void> }).handleSubMessage(message);
    const joins = (client: BotClient, spaceName: string, spaceUserId: string, uuid: string) =>
        told(client, { $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName, user: { spaceUserId, uuid, name: uuid, tags: [] } } });
    const leaves = (client: BotClient, spaceName: string, spaceUserId: string) => told(client, { $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName, spaceUserId } });
    const seen = (client: BotClient, userId: number) =>
        told(client, { $case: 'userJoinedMessage', userJoinedMessage: { userId, name: 'someone', position: { x: 900, y: 900 }, availabilityStatus: 1 } });
    const goes = (client: BotClient, userId: number) => told(client, { $case: 'userLeftMessage', userLeftMessage: { userId } });
    const held = (client: BotClient) => [...(client as unknown as { heldNumbers: Set<number> }).heldNumbers];
    /** Anna (7) and Ben (8) stand in the bot's room, in a bubble with it. */
    async function bubble() {
        const one = bot(false);
        Object.defineProperty(one.client, 'getBotId', { value: () => 'b1' });
        one.behavior.setBot(one.client);
        for (const [number, uuid] of [[7, 'anna'], [8, 'ben']] as const) {
            await seen(one.client, number);
            await joins(one.client, BUBBLE, `${ROOM}_${number}`, uuid);
        }
        one.memory.addMessage('b1', 7, 'my door code is 4711', 'person');
        return one;
    }

    it.each([
        ['the bubble, then the room', ['bubble', 'room']],
        ['the room, then the bubble', ['room', 'bubble']],
    ])('keeps nothing for the number of someone who left %s, and does not take it again for later word of them', async (_order, steps) => {
        const one = await bubble();
        for (const [at, step] of steps.entries()) {
            if (step === 'bubble') await leaves(one.client, BUBBLE, `${ROOM}_7`);
            else await goes(one.client, 7);
            expect(held(one.client)).toEqual(at === 0 ? [7, 8] : [8]);
            expect(one.memory.getMemory('b1', 7) === null).toBe(at === 1);
        }
        await leaves(one.client, BUBBLE, `${ROOM}_7`);
        expect(held(one.client)).toEqual([8]);
        expect(kept(one.behavior)).toBe(one.memory);
        one.client.disconnect();
    });

    it('gives someone who comes back what they left, though nothing was saved yet', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', '');
        const one = await bubble();
        const memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(true);
        one.behavior.setConversationMemory(memory);
        await joins(one.client, BUBBLE, `${ROOM}_7`, 'anna');
        memory.addMessage('b1', 7, 'my door code is 4711', 'person');

        await leaves(one.client, BUBBLE, `${ROOM}_7`);
        await goes(one.client, 7);
        expect(memory.getMemory('b1', 7)).toBeNull();
        await seen(one.client, 7);
        await joins(one.client, BUBBLE, `${ROOM}_7`, 'anna');
        await vi.waitFor(() => expect(memory.getMemory('b1', 7)?.conversationHistory.map((line) => line.message)).toEqual(['my door code is 4711']));
        expect(held(one.client)).toEqual([8, 7]);
        one.client.disconnect();
        vi.unstubAllEnvs();
    });

    it('keeps nothing for people who left the room, once the bot is out of the bubble it was in with them', async () => {
        const one = await bubble();
        const internals = one.client as unknown as { emitLeaveSpace(spaceName: string): Promise<void>; spaces: Map<string, string> };
        internals.emitLeaveSpace = async () => undefined;
        internals.spaces.set(BUBBLE, `${ROOM}_99`);
        await goes(one.client, 7);
        await told(one.client, { $case: 'leaveSpaceRequestMessage', leaveSpaceRequestMessage: { spaceName: BUBBLE } });
        await one.client.leaveSpace(BUBBLE);
        // Ben still stands in the room
        expect(held(one.client)).toEqual([8]);
        expect(one.memory.getMemory('b1', 7)).toBeNull();
        one.client.disconnect();
    });

    it('keeps what is under the number of someone here when a person of that number in another room leaves the world', async () => {
        const one = await bubble();
        await leaves(one.client, WORLD_SPACE, `${OTHER_ROOM}_7`);
        expect(held(one.client)).toEqual([7, 8]);
        expect(one.memory.getMemory('b1', 7)?.conversationHistory).toHaveLength(1);
        one.client.disconnect();
    });

    it('keeps what is under a number another connection still holds when the person leaves', async () => {
        const home = await bubble();
        const call = bot(true);
        call.behavior.setBot(call.client);
        call.behavior.setConversationMemory(home.memory);
        call.number(`${ROOM}_7`);

        await leaves(home.client, BUBBLE, `${ROOM}_7`);
        await goes(home.client, 7);
        expect(home.memory.getMemory('b1', 7)).not.toBeNull();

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
