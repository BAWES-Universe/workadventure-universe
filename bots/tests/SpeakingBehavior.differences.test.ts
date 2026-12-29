/**
 * Social, Patrol and Idle share what they say and how it is sent (SpeakingBehavior, #361). These are the places where
 * they are meant to differ, so that a change to the shared code cannot quietly make one behave like another.
 */
import { describe, expect, it, vi } from 'vitest';

import { IdleBehavior } from '../behaviors/IdleBehavior';
import { PatrolBehavior } from '../behaviors/PatrolBehavior';
import { SocialBehavior } from '../behaviors/SocialBehavior';
import { ConversationMemory } from '../memory/ConversationMemory';

const home = { center: { x: 0, y: 0 }, radius: 200 };
const makers = {
    social: () => new SocialBehavior({ type: 'social', assignedSpace: home } as never),
    patrol: () => new PatrolBehavior({ type: 'patrol', waypoints: [{ x: 0, y: 0 }, { x: 50, y: 0 }] } as never),
    idle: () => new IdleBehavior({ type: 'idle', assignedSpace: home } as never),
};
type Kind = keyof typeof makers;

/** A behaviour whose Brick has no instructions of its own, with the person it speaks to gone from its conversations. */
function ready(kind: Kind, options: { aiProviderRef?: string; nearby?: number[] } = { aiProviderRef: 'provider' }) {
    const behavior = makers[kind]() as any;
    const sent = vi.fn();
    behavior.setBot({
        getBotId: () => 'bot-1',
        getState: () => ({ getPosition: () => ({ x: 0, y: 0 }) }),
        getPlayerInfo: () => ({ name: 'Sam' }),
        getBubbleUserIds: () => undefined,
        getCurrentSpaces: () => ['room#space'],
        getNearbyPlayers: () => (options.nearby ?? [1]).map((userId) => ({ userId })),
        getFullConfig: () => ({ botId: 'bot-1', name: 'Brick', aiProviderRef: options.aiProviderRef }),
        mayGreet: async () => true,
        leaveAllSpaces: vi.fn(async () => undefined),
        sendStreamMessage: sent,
        startTyping: vi.fn(),
        stopTyping: vi.fn(),
    });
    behavior.setConversationMemory(new ConversationMemory());
    const asked = vi.fn(async function* (..._args: unknown[]) {
        yield { content: 'Hello.' };
        yield { done: true };
    });
    behavior.setServices({ generateBotResponseStream: asked, generateGreetingStream: asked } as never, {} as never);
    behavior.returnAfterLeading = vi.fn();
    behavior.userIdToUuid.set(1, 'uuid-1');
    const stored = vi.fn(async () => undefined);
    behavior.conversationStorage = { addMessage: stored };
    const said = () => sent.mock.calls.filter((call) => call[3] === true && call[4] === 'Hello.').length;
    /** The instructions the AI was given on its latest call. */
    const instructions = (at: number) => asked.mock.calls.at(-1)?.[at];
    return { behavior, asked, stored, said, instructions };
}

const friendly = 'You are a friendly bot.';
const helpful = 'You are a helpful bot.';
const approached = ' Respond naturally when someone approaches you.';

describe.each([
    ['social', friendly, friendly + approached, friendly + approached],
    ['patrol', helpful, friendly + approached, helpful + approached],
    ['idle', helpful, helpful + approached, helpful + approached],
] as const)('%s with no instructions from its owner', (kind, reply, greeting, afterLeading) => {
    it('uses its own wording for each kind of line', async () => {
        const { behavior, instructions } = ready(kind);

        await behavior.generateAIResponseStream('room#space', 1, 'hello', 'bot-1');
        expect(instructions(3)).toBe(reply);

        await behavior.generateAIGreeting('room#space', 1, 'bot-1');
        expect(instructions(3)).toBe(greeting);

        await behavior.generateAIGreetingWithLeadingContext('room#space', 1, 'bot-1', null);
        // The goodbye that follows that greeting is asked for too, so read the greeting's own call
        expect(behavior.aiService.generateGreetingStream.mock.calls.map((call: unknown[]) => call[3])).toContain(afterLeading);

        await behavior.sendGoodbyeAndReturn('room#space', 1, 'bot-1', 'person');
        expect(instructions(3)).toBe(helpful);
    });
});

describe.each([
    ['social', 0, 0, 0],
    ['patrol', 1, 1, 0],
    ['idle', 1, 1, 1],
] as const)('%s, once the person has left its conversation', (kind, greetings, goodbyes, savedGoodbyes) => {
    it('says a greeting or goodbye only where it did before', async () => {
        const greeting = ready(kind);
        greeting.behavior.currentSpaceName = 'room#space';
        await greeting.behavior.generateAIGreeting('room#space', 1, 'bot-1');
        expect(greeting.said()).toBe(greetings);

        const goodbye = ready(kind);
        goodbye.behavior.currentSpaceName = 'room#space';
        await goodbye.behavior.sendGoodbyeAndReturn('room#space', 1, 'bot-1', 'person');
        expect(goodbye.said()).toBe(goodbyes);
        expect(goodbye.stored).toHaveBeenCalledTimes(savedGoodbyes);
    });
});

describe.each([
    ['social', 0],
    ['patrol', 0],
    ['idle', 1],
] as const)('%s arriving when no follower is close by', (kind, expected) => {
    it('speaks only where it did before', async () => {
        const { behavior, said } = ready(kind, { aiProviderRef: 'provider', nearby: [] });

        await behavior.sendAreaArrivalMessage('hall', [{ userId: 1, position: { x: 0, y: 0 } }]);

        expect(said()).toBe(expected);
    });
});
