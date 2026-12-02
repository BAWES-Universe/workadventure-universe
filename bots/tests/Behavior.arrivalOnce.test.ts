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
        getPlayerInfo: vi.fn(() => undefined),
        getBubbleUserIds: vi.fn(() => undefined),
        getCurrentSpaces: vi.fn(() => []),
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

for (const [name, make] of Object.entries(behaviors)) {
    describe(`${name} arrival message`, () => {
        for (const type of ['area', 'person'] as const) {
            it(`says it once for a trip to a ${type}, however many ticks it stands at the target`, () => {
                const behavior = make() as any;
                behavior.setBot(createBot() as any);
                // A reply that is still being made while the ticks go by
                const said = vi.spyOn(behavior, type === 'area' ? 'sendAreaArrivalMessage' : 'sendPersonArrivalMessage').mockReturnValue(new Promise(() => undefined));
                behavior.startLeading('person-uuid', { type, name: 'Game Zone', position: { x: 105, y: 100 } });
                for (let tick = 0; tick < 20; tick++) behavior.update(16);
                expect(said).toHaveBeenCalledTimes(1);
            });
        }

        it('says it again on the next trip', async () => {
            const behavior = make() as any;
            behavior.setBot(createBot() as any);
            const said = vi.spyOn(behavior, 'sendAreaArrivalMessage').mockResolvedValue(undefined);
            behavior.startLeading('person-uuid', { type: 'area', name: 'Game Zone', position: { x: 105, y: 100 } });
            behavior.update(16);
            await Promise.resolve();
            await Promise.resolve();
            behavior.startLeading('person-uuid', { type: 'area', name: 'Library', position: { x: 105, y: 100 } });
            behavior.update(16);
            expect(said).toHaveBeenCalledTimes(2);
        });
    });
}

for (const [name, make] of Object.entries(behaviors)) {
    describe(`${name} arrival message while an earlier goodbye is still being made`, () => {
        it('keeps the new trip\'s arrival for when the earlier one is done, instead of losing it', () => {
            const behavior = make() as any;
            behavior.setBot(createBot() as any);
            const said = vi.spyOn(behavior, 'sendAreaArrivalMessage').mockReturnValue(new Promise(() => undefined));
            behavior.startLeading('person-uuid', { type: 'area', name: 'Library', position: { x: 105, y: 100 } });
            // The goodbye of the trip before is still being made
            behavior.isSendingGoodbye = true;
            for (let tick = 0; tick < 5; tick++) behavior.update(16);
            expect(said).not.toHaveBeenCalled();
            // It finished: the new trip says its own, once
            behavior.isSendingGoodbye = false;
            for (let tick = 0; tick < 5; tick++) behavior.update(16);
            expect(said).toHaveBeenCalledTimes(1);
        });
    });
}
