/**
 * A line with a file can finish being read after its connection ended. The behaviour has a new, empty memory by then:
 * the whole line, the meeting it starts and what it says about the person, goes into the memory its turn began with.
 */
import { describe, expect, it, vi } from 'vitest';

import { IdleBehavior } from '../behaviors/IdleBehavior';
import { PatrolBehavior } from '../behaviors/PatrolBehavior';
import { SocialBehavior } from '../behaviors/SocialBehavior';
import { ConversationMemory } from '../memory/ConversationMemory';

const behaviors = {
    social: () => new SocialBehavior({ type: 'social', assignedSpace: { center: { x: 0, y: 0 }, radius: 200 } } as never),
    patrol: () => new PatrolBehavior({ type: 'patrol', waypoints: [{ x: 0, y: 0 }, { x: 50, y: 0 }] } as never),
};

for (const [name, make] of Object.entries(behaviors)) {
    describe(`${name}: a file read past the connection's end`, () => {
        it('starts the meeting and records the line in the memory the turn began with', async () => {
            const behavior = make() as any;
            behavior.setBot({
                getBotId: () => 'bot-1',
                getState: () => ({ getPosition: () => ({ x: 0, y: 0 }) }),
                getPlayerInfo: () => ({ name: 'Sam' }),
                getBubbleUserIds: () => undefined,
                startTyping: vi.fn(),
                stopTyping: vi.fn(),
            });
            const memory = new ConversationMemory();
            behavior.setConversationMemory(memory);
            behavior.userIdToUuid.set(1, 'wa-uuid-1');
            behavior.safeGenerateResponse = vi.fn(async () => undefined);
            behavior.readBubbleFiles = vi.fn(async () => {
                behavior.leaveMemory([1]);
                return { augmented: 'my name is Sam', line: 'my name is Sam [file]', keep: () => undefined, arrived: { heard: undefined } };
            });
            const started = vi.spyOn(memory, 'startConversation');
            const added = vi.spyOn(memory, 'addMessage');
            const learned = vi.spyOn(memory, 'extractPersonalInfo');

            await behavior.turnOf(1)(() => behavior.onChatMessage('space', 'my name is Sam', 1, 'https://files.example/a.pdf'));

            expect(started).toHaveBeenCalledWith('bot-1', 1);
            expect(added).toHaveBeenCalled();
            expect(learned).toHaveBeenCalled();
            expect(behavior.conversationMemory).not.toBe(memory);
            expect(behavior.conversationMemory.getMemory('bot-1', 1)).toBeFalsy();
        });
    });
}

for (const [name, make] of Object.entries(behaviors)) {
    describe(`${name}: a reply finished after the connection's end`, () => {
        it('records the reply and its feeling in the memory the turn began with', async () => {
            const behavior = make() as any;
            behavior.setBot({
                getBotId: () => 'bot-1',
                getState: () => ({ getPosition: () => ({ x: 0, y: 0 }) }),
                getPlayerInfo: () => ({ name: 'Sam' }),
                getBubbleUserIds: () => undefined,
                getFullConfig: () => ({ botId: 'bot-1', name: 'Brick', aiProviderRef: 'provider' }),
                sendStreamMessage: vi.fn(),
                startTyping: vi.fn(),
                stopTyping: vi.fn(),
            });
            const memory = new ConversationMemory();
            behavior.setConversationMemory(memory);
            behavior.setServices(
                {
                    generateBotResponseStream: async function* () {
                        behavior.leaveMemory([1]);
                        yield { content: 'Nice to meet you.' };
                        yield { done: true };
                    },
                } as never,
                {} as never
            );
            const added = vi.spyOn(memory, 'addMessage');
            const felt = vi.spyOn(memory, 'updateEmotionsFromAI');

            await behavior.turnOf(1)(() => behavior.generateAIResponseStream('space', 1, 'hello', 'bot-1'));

            expect(added).toHaveBeenCalledWith('bot-1', 1, 'Nice to meet you.', 'bot', 'space');
            expect(felt).toHaveBeenCalled();
            expect(behavior.conversationMemory).not.toBe(memory);
            expect(behavior.conversationMemory.getMemory('bot-1', 1)).toBeFalsy();
        });
    });
}

const all = { ...behaviors, idle: () => new IdleBehavior({ type: 'idle', assignedSpace: { center: { x: 0, y: 0 }, radius: 200 } } as never) };

for (const [name, make] of Object.entries(all)) {
    describe(`${name}: a greeting or an arrival finished after the connection's end`, () => {
        function ready() {
            const behavior = make() as any;
            behavior.setBot({
                getBotId: () => 'bot-1',
                getUserId: () => 9,
                getState: () => ({ getPosition: () => ({ x: 0, y: 0 }) }),
                getPlayerInfo: () => ({ name: 'Sam' }),
                getBubbleUserIds: () => undefined,
                getCurrentSpaces: () => ['room#space'],
                getNearbyPlayers: () => [{ userId: 1, name: 'Sam' }],
                getFullConfig: () => ({ botId: 'bot-1', name: 'Brick', aiProviderRef: 'provider' }),
                mayGreet: async () => {
                    behavior.leaveMemory([1]);
                    return true;
                },
                leaveAllSpaces: vi.fn(async () => undefined),
                sendStreamMessage: vi.fn(),
                startTyping: vi.fn(),
                stopTyping: vi.fn(),
            });
            const memory = new ConversationMemory();
            behavior.setConversationMemory(memory);
            const says = async function* () {
                behavior.leaveMemory([1]);
                yield { content: 'Good to see you.' };
                yield { done: true };
            };
            const asked = vi.fn(says);
            behavior.setServices({ generateBotResponseStream: asked, generateGreetingStream: asked } as never, {} as never);
            return { behavior, memory, asked, added: vi.spyOn(memory, 'addMessage') };
        }

        it('records the greeting in the memory it began with', async () => {
            const { behavior, added } = ready();
            behavior.conversationMemory.startConversation('bot-1', 1);
            behavior.activeConversations.set(1, { playerId: 1, spaceName: 'room#space', messageQueue: [], pendingAnswers: [] });
            behavior.currentSpaceName = 'room#space';

            await behavior.heldTurn(1)(() => behavior.generateAIGreeting('room#space', 1, 'bot-1'));

            expect(added).toHaveBeenCalledWith('bot-1', 1, 'Good to see you.', 'bot', 'room#space');
            expect(behavior.conversationMemory.getMemory('bot-1', 1)).toBeFalsy();
        });

        it('makes the greeting from what was said before, also when the connection ended while it was being allowed', async () => {
            const { behavior, memory, asked } = ready();
            memory.startConversation('bot-1', 1);
            memory.addMessage('bot-1', 1, 'My boat is called Seagull', 'person', 'room#space');
            behavior.activeConversations.set(1, { playerId: 1, spaceName: 'room#space', messageQueue: [], pendingAnswers: [] });
            behavior.currentSpaceName = 'room#space';

            await behavior.heldTurn(1)(() => behavior.generateAIGreeting('room#space', 1, 'bot-1'));

            expect(JSON.stringify(asked.mock.calls)).toContain('Seagull');
        });

        it('makes a reply from what was said before, also when the connection ended before it was asked for', async () => {
            const { behavior, memory, asked } = ready();
            memory.startConversation('bot-1', 1);
            memory.addMessage('bot-1', 1, 'My boat is called Seagull', 'person', 'room#space');

            await behavior.turnOf(1)(async () => {
                behavior.leaveMemory([1]);
                await behavior.generateAIResponseStream('room#space', 1, 'hello', 'bot-1');
            });

            expect(JSON.stringify(asked.mock.calls)).toContain('Seagull');
        });

        it.each(['sendAreaArrivalMessage', 'sendPersonArrivalMessage'])('%s records what was said on arriving', async (arrival) => {
            const { behavior, added } = ready();

            await behavior[arrival]('the hall', [{ userId: 1, name: 'Sam', position: { x: 0, y: 0 } }]);

            expect(added).toHaveBeenCalledWith('bot-1', 1, 'Good to see you.', 'bot', 'room#space');
            expect(behavior.conversationMemory.getMemory('bot-1', 1)).toBeFalsy();
        });
    });
}


for (const [name, make] of Object.entries(behaviors)) {
    describe(`${name}: a Stop pressed while a sent file is still being read`, () => {
        it('starts no reply to that line once the read ends', async () => {
            const behavior = make() as any;
            const stopTyping = vi.fn();
            behavior.setBot({
                getBotId: () => 'bot-1',
                getState: () => ({ getPosition: () => ({ x: 0, y: 0 }) }),
                getPlayerInfo: () => ({ name: 'Sam' }),
                getBubbleUserIds: () => undefined,
                startTyping: vi.fn(),
                stopTyping,
            });
            behavior.setConversationMemory(new ConversationMemory());
            behavior.userIdToUuid.set(1, 'wa-uuid-1');
            const state = { spaceName: 'space', isGenerating: true, messageQueue: [], pendingAnswers: [], lastMessageTime: Date.now(), generation: 1 };
            behavior.activeConversations.set(1, state);
            behavior.readBubbleFiles = vi.fn(async () => {
                // The Stop lands, and the reply being written ends, while the file is read
                behavior.clearWaiting(state);
                state.isGenerating = false;
                return { augmented: 'look [content]', line: 'look [file]', keep: () => undefined, arrived: { heard: undefined } };
            });
            const replied = vi.fn(async () => undefined);
            behavior.generateAIResponseStream = replied;
            const generate = vi.spyOn(behavior, 'safeGenerateResponse');

            await behavior.onChatMessage('space', 'look', 1, 'https://files.example/a.pdf');

            expect(replied).not.toHaveBeenCalled();
            await expect(generate.mock.results[0].value).resolves.toBe('cancelled');
            expect(stopTyping).toHaveBeenCalledWith('space');
        });
    });
}
