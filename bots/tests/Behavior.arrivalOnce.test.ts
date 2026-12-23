/**
 * A Brick that walks someone somewhere says "we arrived" once per trip. Its update runs every tick and the message is a slow model reply,
 * so before this each tick at the target started another one (20 to 50 goodbyes in a minute).
 */
import { describe, expect, it, vi } from 'vitest';

import { IdleBehavior } from '../behaviors/IdleBehavior';
import { PatrolBehavior } from '../behaviors/PatrolBehavior';
import { SocialBehavior } from '../behaviors/SocialBehavior';

function createBot() {
    const position = { x: 100, y: 100 };
    return {
        getBotId: vi.fn(() => 'bot-1'),
        getUserId: vi.fn(() => 99),
        getState: vi.fn(() => ({
            getPosition: () => ({ ...position }),
            getDirection: () => 0,
            setDirection: vi.fn(),
            setMoving: vi.fn(),
            isMoving: () => false,
            getLastMovedAt: () => 0,
        })),
        getNearbyPlayers: vi.fn(() => [{ userId: 1, name: 'Khalid', position: { x: 110, y: 100 } }]),
        getPlayerInfo: vi.fn(() => ({ userId: 1, uuid: 'person-uuid', name: 'Khalid', position: { x: 110, y: 100 } })),
        isOtherBot: vi.fn(() => false),
        stopAndUpdate: vi.fn(),
        say: vi.fn(),
        sendGuideTrip: vi.fn(),
        sendFollowRequest: vi.fn(),
        getBubbleUserIds: vi.fn(() => undefined),
        getCurrentSpaces: vi.fn(() => ['room#conversation']),
        getFullConfig: vi.fn(() => ({ aiProviderRef: 'provider', chatInstructions: 'You are Zed.' })),
        startTyping: vi.fn(),
        stopTyping: vi.fn(),
        sendStreamMessage: vi.fn(),
        leaveAllSpaces: vi.fn(async () => undefined),
        getIsFollowingPath: vi.fn(() => false),
        hasPathfinding: vi.fn(() => true),
        isWalkable: vi.fn(() => true),
        moveToWithPathfinding: vi.fn(async () => true),
        updatePathFollowing: vi.fn(),
        cancelPathfinding: vi.fn(),
        sendFollowAbort: vi.fn(),
        sendPosition: vi.fn(),
        getAllPeople: vi.fn(() => []),
        stop: vi.fn(),
        moveTo: vi.fn(),
    };
}

const behaviors = {
    social: () => new SocialBehavior({ type: 'social', assignedSpace: { center: { x: 0, y: 0 }, radius: 200 } } as never),
    patrol: () => new PatrolBehavior({ type: 'patrol', waypoints: [{ x: 0, y: 0 }, { x: 50, y: 0 }] } as never),
    idle: () => new IdleBehavior({ type: 'idle' } as never),
};

/**
 * The real arrival senders run. The model's reply is a stream a test holds back (`finish()` lets the next one through), so the ticks that
 * go by while a goodbye is being made are the real ones. What is checked is what people see: the finished goodbyes the bot sent.
 */
function setUp(make: () => unknown) {
    const behavior = make() as any;
    const bot = createBot();
    behavior.setBot(bot as any);
    const gates: Array<() => void> = [];
    let started = 0;
    const aiService = {
        generateBotResponseStream: vi.fn(async function* () {
            const n = ++started;
            await new Promise<void>((resolve) => gates.push(resolve));
            yield { content: `Goodbye ${n}`, done: false };
            yield { content: '', done: true };
        }),
    };
    behavior.setServices(aiService as any, {} as any);
    const said = () => (bot.sendStreamMessage.mock.calls as unknown[][]).filter((call) => call[2] === '' && call[3] === true && typeof call[4] === 'string' && (call[4] as string).startsWith('Goodbye')).map((call) => call[4]);
    // Nobody is said goodbye to any more: the reply is done once it was sent, and the Brick stays with them
    const finish = async () => {
        const before = said().length;
        gates.splice(0).forEach((open) => open());
        await vi.waitFor(() => expect(said().length).toBeGreaterThan(before));
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const lead = (type: 'area' | 'person', name: string) =>
        behavior.startLeading({ userId: 1, arabic: false }, { type, name, position: { x: 105, y: 100 } }).begin() as Promise<boolean>;
    return { behavior, bot, aiService, said, finish, lead };
}

for (const [name, make] of Object.entries(behaviors)) {
    describe(`${name} arrival message`, () => {
        for (const type of ['area', 'person'] as const) {
            it(`says it once for a trip to a ${type}, however many ticks it stands at the target`, async () => {
                const { behavior, bot, aiService, said, finish, lead } = setUp(make);
                await lead(type, 'Game Zone');
                // The reply is still being made while the ticks go by
                for (let tick = 0; tick < 20; tick++) behavior.update(16);
                expect(aiService.generateBotResponseStream).toHaveBeenCalledTimes(1);
                await finish();
                for (let tick = 0; tick < 5; tick++) behavior.update(16);
                expect(said()).toEqual(['Goodbye 1']);
                expect(bot.leaveAllSpaces).not.toHaveBeenCalled();
            });
        }

        it('says it again on the next trip', async () => {
            const { behavior, bot, said, finish, lead } = setUp(make);
            await lead('area', 'Game Zone');
            behavior.update(16);
            await finish();
            expect(said()).toEqual(['Goodbye 1']);
            await lead('area', 'Library');
            for (let tick = 0; tick < 5; tick++) behavior.update(16);
            await finish();
            expect(said()).toEqual(['Goodbye 1', 'Goodbye 2']);
        });

        it('keeps a new trip\'s goodbye for when the one before is done, instead of losing it', async () => {
            const { behavior, aiService, said, finish, lead } = setUp(make);
            await lead('area', 'Game Zone');
            behavior.update(16);
            // A new trip starts while the first goodbye is still being made: its ticks wait, they do not use up its claim
            await lead('area', 'Library');
            for (let tick = 0; tick < 5; tick++) behavior.update(16);
            expect(aiService.generateBotResponseStream).toHaveBeenCalledTimes(1);
            await finish();
            for (let tick = 0; tick < 5; tick++) behavior.update(16);
            await finish();
            expect(said()).toEqual(['Goodbye 1', 'Goodbye 2']);
        });
    });
}
