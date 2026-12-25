/**
 * A Brick taking someone to a place: the real BotClient, behaviors and pathfinder in a simulated room. The person walks
 * behind it while the "server" has them following.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GuideAnswer, GuideTripReason, GuideTripState } from '@workadventure/messages';

import { BotClient } from '../client/BotClient';
import { VisitingBrickBehavior } from '../behaviors/VisitingBrickBehavior';
import { HomedBrickBehavior } from '../behaviors/HomedBrickBehavior';

const OWNER = 'uuid-owner';
const W = 60;
const H = 30;
const BOT_ID = 99;

interface Point {
    x: number;
    y: number;
}

/** `lag`: how long the asker's game takes to set their Woka off once they are asked to follow. */
async function room(kind: 'visiting' | 'homed', options: { wall?: boolean; lag?: number } = {}) {
    vi.useFakeTimers({ now: 1_000_000 });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const grid = Array.from({ length: H }, () => Array(W).fill(0) as number[]);
    // A wall with a doorway off to the side
    if (options.wall) for (let y = 3; y < H; y++) grid[y][25] = 1;
    const solid = (x: number, y: number) => grid[Math.floor(y / 32)]?.[Math.floor(x / 32)] !== 0;

    const bot = new BotClient({
        botId: 'b',
        name: 'Brick',
        roomUrl: 'http://x/r',
        pusherUrl: 'http://x',
        position: { x: 240, y: 480 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
    } as never);
    const inside = bot as any;
    const sent: any[] = [];
    inside.send = (message: any) => {
        sent.push(message.message);
        return true;
    };
    inside.connected = true;
    inside.joined = true;
    inside.userId = BOT_ID;

    // A visiting Brick walks only with its owner, so there the one asking is the owner, and the friend is beside them
    const asker = { userId: 1, name: 'Khalid', uuid: kind === 'visiting' ? OWNER : 'uuid-khalid', position: { x: 280, y: 480 } };
    const friend = { userId: 2, name: 'Friend', uuid: 'uuid-friend', position: { x: 200, y: 480 } };
    inside.players.set(1, asker);
    if (kind === 'visiting') inside.players.set(2, friend);
    bot.initializePathfinding(grid, { width: 32, height: 32 });

    const behavior: any =
        kind === 'visiting'
            ? new VisitingBrickBehavior({
                  type: 'idle',
                  responseRadius: 0,
                  greetingMessages: [],
                  ownerUuid: OWNER,
                  onOwnerGone: () => undefined,
              } as never)
            : new HomedBrickBehavior({ type: 'idle', responseRadius: 0, greetingMessages: [] } as never);
    behavior.setSpawnPosition?.({ x: 240, y: 480 });
    bot.setBehavior(behavior);
    behavior.engagedWithUsers.set(1, { spaceName: 's#1' });
    behavior.isEngaged = true;

    let inBubble = true;
    let movesFrom = 0;
    /** How many follow requests the server has dealt with. */
    let answered = 0;
    const arrivals: string[] = [];
    behavior.sendAreaArrivalMessage = async (place: string) => void arrivals.push(place);
    behavior.sendPersonArrivalMessage = async (place: string) => void arrivals.push(place);

    const world = {
        bot,
        behavior,
        asker,
        friend,
        sent,
        arrivals,
        grid,
        /** Whether the asker takes a follow request. */
        obeys: true,
        following: false,
        /** No bubble is made, however close they are. */
        noBubble: false,
        /** Their Woka stands for this long from now, though they still follow. */
        stall(ms: number) {
            movesFrom = Date.now() + ms;
        },
        trips: () => sent.filter((m) => m.$case === 'guideTripMessage').map((m) => m.guideTripMessage),
        states: () => world.trips().map((trip) => trip.state as GuideTripState),
        requests: () => sent.filter((m) => m.$case === 'followRequestMessage').map((m) => m.followRequestMessage),
        words: () =>
            sent
                .filter((m) => m.$case === 'setPlayerDetailsMessage')
                .map((m) => m.setPlayerDetailsMessage.sayMessage?.message as string)
                .filter(Boolean),
        at: (): Point => bot.getState().getPosition(),
        gap: () => Math.hypot(world.at().x - asker.position.x, world.at().y - asker.position.y),
        async deliver(message: unknown) {
            await inside.handleSubMessage(message);
        },
        async lead(
            position: Point,
            extra: { arabic?: boolean; type?: 'area' | 'person'; userId?: number; by?: number; tripId?: string } = {}
        ) {
            const done = bot.leadPersonToTarget(
                { userId: extra.by ?? 1, arabic: extra.arabic ?? false, tripId: extra.tripId },
                { type: extra.type ?? 'area', name: 'Stage', position: { ...position }, userId: extra.userId }
            );
            // Caught at once: a refusal comes while the clock is moved, before anyone awaits it
            const refused = done.then(
                () => undefined,
                (error: unknown) => error
            );
            await vi.advanceTimersByTimeAsync(5);
            const error = await refused;
            if (error) throw error;
        },
        async letGo() {
            world.following = false;
            await world.deliver({ $case: 'followAbortMessage', followAbortMessage: { leader: BOT_ID, follower: 1 } });
        },
        async run(seconds: number) {
            for (let n = 0; n < seconds * 30; n++) {
                await vi.advanceTimersByTimeAsync(33);
                bot.update(33);
                // The server's part: each forced follow is confirmed once
                const requests = world.requests();
                if (requests.length > answered) {
                    answered = requests.length;
                    if (world.obeys) {
                        world.following = true;
                        world.stall(options.lag ?? 0);
                        await world.deliver({
                            $case: 'followConfirmationMessage',
                            followConfirmationMessage: { leader: BOT_ID, follower: 1 },
                        });
                    }
                }
                if (world.following && Date.now() >= movesFrom) {
                    const p = world.at();
                    const dx = p.x - asker.position.x;
                    const dy = p.y - asker.position.y;
                    const d = Math.hypot(dx, dy);
                    if (d * d >= 2000) {
                        const step = 180 * 0.033;
                        const x = asker.position.x + (dx / d) * step;
                        const y = asker.position.y + (dy / d) * step;
                        if (!solid(x, asker.position.y)) asker.position.x = x;
                        if (!solid(asker.position.x, y)) asker.position.y = y;
                    }
                }
                // Back's part: a bubble with whoever is close, told only when it changes
                const close = !world.noBubble && world.gap() < 120;
                if (close !== inBubble) {
                    inBubble = close;
                    if (close) world.behavior.engagedWithUsers.set(1, { spaceName: 's#1' });
                    else world.behavior.engagedWithUsers.delete(1);
                    world.behavior.isEngaged = world.behavior.engagedWithUsers.size > 0;
                }
            }
        },
    };
    return world;
}

const STAGE = { x: 1616, y: 496 };
const toStage = (at: Point) => Math.hypot(at.x - STAGE.x, at.y - STAGE.y);

describe('a Brick guiding someone', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('gets a visiting Brick all the way there instead of turning back to its owner', async () => {
        const world = await room('visiting');
        await world.lead(STAGE);

        // Only the owner is asked: whoever else is around stays put, and there is nobody to say goodbye to
        expect(world.requests()).toEqual([expect.objectContaining({ forceFollow: true, people: [1] })]);
        expect(world.words()).toEqual([]);

        await world.run(15);

        expect(toStage(world.at())).toBeLessThan(60);
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ARRIVED]);
        expect(world.arrivals).toEqual(['Stage']);
        expect(world.words()).toContain('Here we are: Stage');
    });

    it('stays with them once there, and goes back to its owner when they walk off', async () => {
        const world = await room('visiting');
        await world.lead(STAGE);
        await world.run(15);
        await world.run(10);
        expect(toStage(world.at())).toBeLessThan(60);

        world.following = false;
        world.obeys = false;
        world.asker.position = { x: 1000, y: 800 };
        await world.run(70);

        expect(world.gap()).toBeLessThan(120);
        expect(world.arrivals).toEqual(['Stage']);
    });

    it('speaks Arabic to someone who asked in Arabic', async () => {
        const world = await room('visiting');
        await world.lead(STAGE, { arabic: true });
        await world.run(15);

        expect(world.words()).toEqual(['وصلنا: Stage']);
    });

    it('waits when they stop following, and goes on once they are back and still', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(2);
        await world.letGo();
        const stoppedAt = { ...world.at() };
        await world.run(0.5);

        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_WAITING]);
        expect(world.words()).toContain("Take your time, I'm here");

        // They walk back up to it
        world.asker.position = { x: stoppedAt.x - 30, y: stoppedAt.y };
        await world.run(12);

        expect(world.requests()[1]).toEqual(expect.objectContaining({ people: [1] }));
        expect(toStage(world.at())).toBeLessThan(60);
        expect(world.at().x).toBeGreaterThan(stoppedAt.x);
        expect(world.states()).toEqual([
            GuideTripState.GUIDE_GOING,
            GuideTripState.GUIDE_WAITING,
            GuideTripState.GUIDE_GOING,
            GuideTripState.GUIDE_ARRIVED,
        ]);
    });

    /** Sara and a bot stand in the bubble too. */
    const crowd = (world: Awaited<ReturnType<typeof room>>) => {
        const sara = addSara(world, { x: 260, y: 520 });
        const otherBot = 98;
        vi.spyOn(world.bot, 'isOtherBot').mockImplementation((id) => id === otherBot);
        (world.behavior as any).engagedWithUsers.set(sara.userId, { spaceName: 's#1' });
        (world.behavior as any).engagedWithUsers.set(otherBot, { spaceName: 's#1' });
        return sara;
    };

    it('walks the one who asked, and only asks the other people in the bubble, once', async () => {
        const world = await room('homed');
        const sara = crowd(world);
        await world.lead(STAGE);

        const asked = [
            expect.objectContaining({ forceFollow: true, people: [1] }),
            expect.objectContaining({ forceFollow: false, people: [sara.userId] }),
        ];
        expect(world.requests()).toEqual(asked);
        await world.run(15);
        expect(world.requests()).toEqual(asked);
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ARRIVED]);
    });

    it.each(['an accepted offer', 'a visiting Brick'])('asks nobody else along for %s', async (what) => {
        const world = await room(what === 'a visiting Brick' ? 'visiting' : 'homed');
        crowd(world);
        await world.lead(STAGE, { tripId: what === 'an accepted offer' ? 'offer-1' : undefined });

        expect(world.requests()).toEqual([expect.objectContaining({ forceFollow: true, people: [1] })]);
    });

    it('asks only the one who accepted its offer to follow, by name', async () => {
        const world = await room('homed');
        await world.lead(STAGE, { tripId: 'offer-1' });

        expect(world.requests()).toEqual([expect.objectContaining({ people: [1] })]);
    });

    it('asks them again once they are close, although they stay in another bubble', async () => {
        const world = await room('homed');
        world.noBubble = true;
        await world.lead(STAGE, { tripId: 'offer-1' });
        await world.run(2);
        await world.letGo();
        const stoppedAt = { ...world.at() };

        // Closer than before, but still too far to be pulled along
        world.asker.position = { x: stoppedAt.x - 300, y: stoppedAt.y };
        await world.run(2);
        world.asker.position = { x: stoppedAt.x - 250, y: stoppedAt.y };
        await world.run(2);
        expect(world.requests()).toHaveLength(1);

        world.asker.position = { x: stoppedAt.x - 30, y: stoppedAt.y };
        await world.run(12);

        expect(world.requests()[1]).toEqual(expect.objectContaining({ people: [1] }));
        expect(world.states().at(-1)).toBe(GuideTripState.GUIDE_ARRIVED);
    });

    it('never walks on alone, and goes back after waiting as long as the limit says', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(2);
        await world.letGo();
        world.obeys = false;
        world.asker.position = { x: 100, y: 800 };
        await world.run(1);
        const waitingAt = { ...world.at() };
        await world.run(27);
        expect(world.at()).toEqual(waitingAt);
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_WAITING]);

        await world.run(12);

        expect(world.trips().at(-1)).toMatchObject({
            state: GuideTripState.GUIDE_LEFT,
            reason: GuideTripReason.GUIDE_WAITED,
        });
        expect(world.words()).toContain("I'll head back now");
        expect(Math.hypot(world.at().x - 240, world.at().y - 480)).toBeLessThan(60);
    });

    /** A Brick that lives here, whose owner (the friend) is in the room. */
    const homeOfFriend = (world: Awaited<ReturnType<typeof room>>) => {
        (world.bot as any).fullConfig = { brick: { home: { ownerUuid: world.friend.uuid, ownerName: 'Friend' } } };
        (world.bot as any).players.set(2, world.friend);
    };

    it('goes to its owner when called, saying why', async () => {
        const world = await room('homed');
        homeOfFriend(world);
        await world.lead(STAGE);
        await world.run(2);

        await expect(world.bot.summonToPlayer('uuid-khalid', world.asker.position)).rejects.toThrow();
        const summon = world.bot.summonToPlayer(world.friend.uuid, world.friend.position);
        await vi.advanceTimersByTimeAsync(5);
        await summon;
        world.following = false;
        await world.run(30);

        expect(world.trips().at(-1)).toMatchObject({
            state: GuideTripState.GUIDE_LEFT,
            reason: GuideTripReason.GUIDE_CALLED_BACK,
        });
        expect(world.words()).toContain('Friend needs me, sorry!');
        expect(Math.hypot(world.at().x - world.friend.position.x, world.at().y - world.friend.position.y)).toBeLessThan(
            120
        );
    });

    it('says it cannot find a way once the way is shut', async () => {
        const world = await room('homed', { wall: true });
        await world.lead(STAGE);
        await world.run(2);
        for (let y = 0; y < H; y++) world.grid[y][25] = 1;
        world.bot.initializePathfinding(world.grid, { width: 32, height: 32 });
        world.bot.cancelPathfinding();
        await world.run(10);

        expect(world.trips().at(-1)).toMatchObject({
            state: GuideTripState.GUIDE_LEFT,
            reason: GuideTripReason.GUIDE_BLOCKED,
        });
        expect(world.words()).toContain("I can't find a way there");
    });

    it('goes where a person went', async () => {
        const world = await room('homed');
        const sara = { userId: 3, name: 'Sara', uuid: 'uuid-sara', position: { x: 1200, y: 480 } };
        (world.bot as any).players.set(3, sara);
        await world.lead(sara.position, { type: 'person', userId: 3 });
        await world.run(2);
        sara.position = { x: 1200, y: 800 };
        await world.run(12);

        expect(Math.hypot(world.at().x - 1200, world.at().y - 800)).toBeLessThan(60);
        expect(world.states().at(-1)).toBe(GuideTripState.GUIDE_ARRIVED);
    });

    it('says so when the person it was taking them to has gone', async () => {
        const world = await room('homed');
        const sara = { userId: 3, name: 'Sara', uuid: 'uuid-sara', position: { x: 1200, y: 480 } };
        (world.bot as any).players.set(3, sara);
        await world.lead(sara.position, { type: 'person', userId: 3 });
        await world.run(2);
        (world.bot as any).players.delete(3);
        await world.run(1);

        expect(world.trips().at(-1)).toMatchObject({
            state: GuideTripState.GUIDE_LEFT,
            reason: GuideTripReason.GUIDE_TARGET_GONE,
        });
    });

    it('walks a visiting Brick for nobody but its owner', async () => {
        const world = await room('visiting');

        await expect(world.lead(STAGE, { by: 2 })).rejects.toThrow('You stay with');

        expect(world.trips()).toEqual([]);
        expect(world.requests()).toEqual([]);
        expect((world.behavior as any).getGuide()).toBeNull();
    });

    describe('invited from across the room', () => {
        /** The asker stands far off, in no bubble with it. */
        const far = async (position: Point) => {
            const world = await room('homed');
            world.asker.position = { ...position };
            (world.behavior as any).engagedWithUsers.clear();
            return world;
        };

        it('comes to them first, then walks there with them as ever', async () => {
            const world = await far({ x: 800, y: 480 });
            await world.lead(STAGE);
            expect(world.states()).toEqual([GuideTripState.GUIDE_COMING]);
            expect(world.requests()).toEqual([]);

            await world.run(5);
            expect(world.states().slice(0, 2)).toEqual([GuideTripState.GUIDE_COMING, GuideTripState.GUIDE_GOING]);
            await world.run(20);
            expect(world.states().at(-1)).toBe(GuideTripState.GUIDE_ARRIVED);
            expect(toStage(world.at())).toBeLessThan(60);
        });

        it('goes by the offer they accepted, and after them as they move', async () => {
            const world = await far({ x: 800, y: 480 });
            await world.lead(STAGE, { tripId: 'offer-1' });
            await world.run(1);
            world.asker.position = { x: 800, y: 800 };
            await world.run(8);

            expect(world.trips()[0]).toMatchObject({ tripId: 'offer-1', state: GuideTripState.GUIDE_COMING });
            expect(world.states()).toContain(GuideTripState.GUIDE_GOING);
        });

        it('stops on Stop while still on its way to them', async () => {
            const world = await far({ x: 1500, y: 800 });
            await world.lead(STAGE);
            await world.run(1);
            const { tripId } = world.trips()[0];
            await world.deliver({
                $case: 'guideAnswerMessage',
                guideAnswerMessage: { guide: BOT_ID, tripId, answer: GuideAnswer.GUIDE_STOP },
            });
            await world.run(10);

            expect(world.states()).toEqual([GuideTripState.GUIDE_COMING, GuideTripState.GUIDE_ENDED]);
            expect(world.requests()).toEqual([]);
        });

        it('gives up once it has not got any nearer for the waiting time', async () => {
            const world = await far({ x: 1616, y: 720 });
            // Shut in a box it cannot get to
            for (let x = 48; x <= 52; x++) {
                for (let y = 20; y <= 24; y++) if (x !== 50 || y !== 22) world.grid[y][x] = 1;
            }
            world.bot.initializePathfinding(world.grid, { width: 32, height: 32 });
            await world.lead(STAGE);
            await world.run(60);

            expect(world.trips().at(-1)).toMatchObject({
                state: GuideTripState.GUIDE_LEFT,
                reason: GuideTripReason.GUIDE_BLOCKED,
            });
            expect((world.behavior as any).getGuide()).toBeNull();
        });

        it('sets off at once when they are beside it already', async () => {
            const world = await far({ x: 280, y: 480 });
            await world.lead(STAGE);

            expect(world.states()).toEqual([GuideTripState.GUIDE_GOING]);
        });
    });

    it('ends the trip when they press Stop', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(2);
        const { tripId } = world.trips()[0];
        world.following = false;
        world.obeys = false;
        await world.deliver({
            $case: 'guideAnswerMessage',
            guideAnswerMessage: { guide: BOT_ID, tripId, answer: GuideAnswer.GUIDE_STOP },
        });
        await world.run(15);

        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ENDED]);
        expect(toStage(world.at())).toBeGreaterThan(600);
        expect(world.arrivals).toEqual([]);
    });

    const toHome = (at: Point) => Math.hypot(at.x - 240, at.y - 480);
    const callFrom = async (world: Awaited<ReturnType<typeof room>>, uuid: string, position: Point) => {
        const summon = world.bot.summonToPlayer(uuid, position);
        await vi.advanceTimersByTimeAsync(5);
        await summon;
    };

    it('just goes to its owner when the owner it was guiding calls it', async () => {
        const world = await room('visiting');
        (world.bot as any).players.delete(2);
        await world.lead(STAGE);
        await world.run(2);
        await callFrom(world, OWNER, world.asker.position);
        world.following = false;

        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ENDED]);
        expect(world.words()).toEqual([]);
        expect((world.behavior as any).isSummoned).toBe(true);
    });

    describe('asked for a place with no way there', () => {
        /** Inside a closed box. */
        const SHUT = { x: 1616, y: 720 };
        const shut = (world: Awaited<ReturnType<typeof room>>) => {
            for (let x = 48; x <= 52; x++) {
                for (let y = 20; y <= 24; y++) if (x !== 50 || y !== 22) world.grid[y][x] = 1;
            }
            world.bot.initializePathfinding(world.grid, { width: 32, height: 32 });
        };

        it.each([true, false])(
            'stays with them where it is, then goes back to its own spot (spawn position: %s)',
            async (spawned) => {
                const world = await room('homed');
                if (!spawned) (world.behavior as any).spawnPosition = null;
                await world.lead(STAGE);
                await world.run(15);
                shut(world);

                await expect(world.lead(SHUT)).rejects.toThrow();
                world.following = false;
                await world.run(8);
                expect(toStage(world.at())).toBeLessThan(60);

                world.obeys = false;
                world.asker.position = { x: 1000, y: 800 };
                await world.run(40);
                expect(toHome(world.at())).toBeLessThan(60);
            }
        );

        it('does nothing when it is at its own spot', async () => {
            const world = await room('homed');
            shut(world);

            await expect(world.lead(SHUT)).rejects.toThrow();

            expect((world.behavior as any).getGuide()).toBeNull();
            expect(world.trips()).toEqual([]);
        });

        it('takes away the bar of the trip it gave up for it', async () => {
            const world = await room('homed');
            await world.lead(STAGE);
            await world.run(2);
            shut(world);

            await expect(world.lead(SHUT)).rejects.toThrow();

            expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ENDED]);
        });
    });

    it.each([true, false])(
        'still goes back to where it first set off from after a second trip (spawn position: %s)',
        async (spawned) => {
            const world = await room('homed');
            if (!spawned) (world.behavior as any).spawnPosition = null;
            await world.lead(STAGE);
            await world.run(3);
            await world.lead({ x: 1200, y: 800 });
            await world.run(15);
            world.following = false;
            world.obeys = false;
            world.asker.position = { x: 200, y: 100 };
            await world.run(40);

            expect(toHome(world.at())).toBeLessThan(60);
        }
    );

    it('stays once there although their bubble broke, for as long as they are close', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(15);
        world.following = false;
        world.obeys = false;
        world.asker.position = { x: world.at().x - 80, y: world.at().y };
        (world.behavior as any).engagedWithUsers.clear();
        await world.run(10);

        expect(toStage(world.at())).toBeLessThan(60);
        expect((world.behavior as any).getGuide()).not.toBeNull();
    });

    it('arrives only once a follower who is behind has caught up', async () => {
        const world = await room('homed');
        await world.lead({ x: 440, y: 480 });
        await world.run(0.6);
        // Their Woka stands while the Brick walks the last stretch, not far enough for it to hold
        world.stall(1_500);
        let gapOnArrival = 0;
        for (let n = 0; n < 40 && !gapOnArrival; n++) {
            await world.run(0.2);
            if (world.states().includes(GuideTripState.GUIDE_ARRIVED)) gapOnArrival = world.gap();
        }

        expect(gapOnArrival).toBeGreaterThan(0);
        expect(gapOnArrival).toBeLessThanOrEqual(64);
    });

    it('arrives when they stop following right at the target', async () => {
        const world = await room('homed');
        await world.lead({ x: 440, y: 480 });
        await world.run(0.6);
        world.stall(60_000);
        await world.run(0.8);
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING]);
        expect(world.gap()).toBeGreaterThan(64);
        await world.letGo();

        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ARRIVED]);
    });

    it.each([1_200, 2_500])('stands for a follower whose game is slow to start (%sms), without a word', async (lag) => {
        const world = await room('homed', { lag });
        await world.lead(STAGE);
        let widest = 0;
        for (let n = 0; n < 75; n++) {
            await world.run(0.2);
            widest = Math.max(widest, world.gap());
        }

        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ARRIVED]);
        expect(world.words()).not.toContain("Take your time, I'm here");
        expect(widest).toBeLessThan(160);
    });

    it('waits for a follower who stops coming closer, and does not hold for ever', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(2);
        world.stall(60_000);
        await world.run(2);
        const heldAt = { ...world.at() };
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING]);
        await world.run(2);

        expect(world.at()).toEqual(heldAt);
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_WAITING]);
    });

    it.each([false, true])(
        'goes on once a stalled follower catches up, without asking again (bubble gone: %s)',
        async (noBubble) => {
            const world = await room('homed');
            await world.lead(STAGE);
            await world.run(2);
            world.noBubble = noBubble;
            world.stall(5_000);
            await world.run(4);
            expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_WAITING]);
            await world.run(15);

            expect(world.requests()).toHaveLength(1);
            expect(world.states()).toEqual([
                GuideTripState.GUIDE_GOING,
                GuideTripState.GUIDE_WAITING,
                GuideTripState.GUIDE_GOING,
                GuideTripState.GUIDE_ARRIVED,
            ]);
            expect(toStage(world.at())).toBeLessThan(60);
        }
    );

    it('gives up after its waiting time on a follower who is stalled for good', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(2);
        world.stall(600_000);
        await world.run(45);

        expect(world.requests()).toHaveLength(1);
        expect(world.states()).toEqual([
            GuideTripState.GUIDE_GOING,
            GuideTripState.GUIDE_WAITING,
            GuideTripState.GUIDE_LEFT,
        ]);
        expect(world.trips().at(-1)).toMatchObject({ reason: GuideTripReason.GUIDE_WAITED });
    });

    it('asks a follower again on a new trip, and ignores the echo of ending the last one', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(2);
        const before = world.sent.length;
        await world.lead({ x: 1200, y: 800 });
        const follows = world.sent.slice(before).filter((m) => m.$case.startsWith('follow'));
        expect(follows.map((m) => m.$case)).toEqual(['followAbortMessage', 'followRequestMessage']);
        // The server's answers, in that order: the old follow ends, then the new request is confirmed
        await world.letGo();
        expect(world.states().at(-1)).toBe(GuideTripState.GUIDE_GOING);
        await world.run(15);

        expect(world.states()).toEqual([
            GuideTripState.GUIDE_GOING,
            GuideTripState.GUIDE_ENDED,
            GuideTripState.GUIDE_GOING,
            GuideTripState.GUIDE_ARRIVED,
        ]);
    });

    it('sets a visiting Brick off back to its owner at once, faster than its walk', async () => {
        const world = await room('visiting');
        await world.lead(STAGE);
        await world.run(15);
        world.following = false;
        world.obeys = false;
        world.asker.position = { x: 1000, y: 800 };
        const from = world.gap();
        await world.run(1);

        expect((world.behavior as any).isReturning).toBe(true);
        expect(from - world.gap()).toBeGreaterThan(35);

        await world.run(40);
        expect(world.gap()).toBeLessThan(120);
        expect((world.behavior as any).isReturning).toBe(false);
    });

    it.each(['its owner leaves', 'it is called', 'it starts a new trip'])(
        'stops counting as on its way back when %s',
        async (what) => {
            const world = await room('visiting');
            await world.lead(STAGE);
            await world.run(15);
            world.following = false;
            world.obeys = false;
            world.asker.position = { x: 1000, y: 800 };
            await world.run(2);
            expect((world.behavior as any).isReturning).toBe(true);

            if (what === 'its owner leaves') (world.bot as any).players.delete(1);
            if (what === 'it is called') await callFrom(world, OWNER, world.asker.position);
            if (what === 'it starts a new trip') await world.lead(STAGE);
            await world.run(1);

            expect((world.behavior as any).isReturning).toBe(false);
        }
    );

    const SARA = { userId: 3, name: 'Sara', uuid: 'uuid-sara' };
    const addSara = (world: Awaited<ReturnType<typeof room>>, position: Point) => {
        const sara = { ...SARA, position };
        (world.bot as any).players.set(3, sara);
        return sara;
    };
    const bubble = (world: Awaited<ReturnType<typeof room>>) =>
        (world.behavior as any).engagedWithUsers as Map<number, unknown>;
    /** Got there, and the asker stands five tiles off: still close, but in no bubble with it. */
    const arriveAndStepAway = async (world: Awaited<ReturnType<typeof room>>) => {
        await world.lead(STAGE);
        await world.run(15);
        world.following = false;
        world.obeys = false;
        world.asker.position = { x: world.at().x - 160, y: world.at().y };
        await world.run(0.5);
        expect(bubble(world).size).toBe(0);
    };

    it('once there, is free for a call as soon as nobody is in its bubble, and goes home after it', async () => {
        const world = await room('homed');
        await arriveAndStepAway(world);
        const sara = addSara(world, { x: 1300, y: 800 });
        const words = world.words();

        await callFrom(world, sara.uuid, sara.position);

        expect((world.behavior as any).getGuide()).toBeNull();
        expect((world.behavior as any).isSummoned).toBe(true);
        expect((world.behavior as any).originalPosition).toEqual({ x: 240, y: 480 });
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ARRIVED]);
        expect(world.words()).toEqual(words);

        await world.run(5);
        (world.bot as any).players.delete(3);
        await world.run(30);
        expect(toHome(world.at())).toBeLessThan(60);
    });

    it('once there, is still busy while the asker or someone else is in its bubble', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(15);
        const sara = addSara(world, { x: 1300, y: 800 });
        const call = (uuid: string) => world.bot.summonToPlayer(uuid, sara.position);
        // As the game tells it who is who
        (world.behavior as any).userIdToUuid.set(1, world.asker.uuid);

        await expect(call(sara.uuid)).rejects.toMatchObject({ withYou: false });
        await expect(call(world.asker.uuid)).rejects.toMatchObject({ withYou: true });

        world.following = false;
        world.obeys = false;
        world.asker.position = { x: world.at().x - 160, y: world.at().y };
        await world.run(0.5);
        bubble(world).set(4, { spaceName: 's#1' });
        await expect(call(sara.uuid)).rejects.toMatchObject({ withYou: false });
        expect((world.behavior as any).getGuide()).not.toBeNull();

        bubble(world).clear();
        await callFrom(world, sara.uuid, sara.position);
        expect((world.behavior as any).isSummoned).toBe(true);
    });

    it('goes back by itself once nobody has been in its bubble for the waiting time', async () => {
        const world = await room('homed');
        // Another bot in the bubble is nobody
        vi.spyOn(world.bot, 'isOtherBot').mockImplementation((userId) => userId === 5);
        await arriveAndStepAway(world);
        bubble(world).set(5, { spaceName: 's#1' });
        await world.run(28);
        expect(toStage(world.at())).toBeLessThan(60);
        expect((world.behavior as any).getGuide()).not.toBeNull();

        await world.run(3);
        expect((world.behavior as any).getGuide()).toBeNull();
        await world.run(40);
        expect(toHome(world.at())).toBeLessThan(60);
    });

    it('starts the waiting time again when a bubble comes back', async () => {
        const world = await room('homed');
        await arriveAndStepAway(world);
        await world.run(20);
        bubble(world).set(4, { spaceName: 's#1' });
        await world.run(2);
        bubble(world).delete(4);
        await world.run(25);
        expect((world.behavior as any).getGuide()).not.toBeNull();

        await world.run(8);
        expect((world.behavior as any).getGuide()).toBeNull();
    });

    it('does not go back before an arrival message still being made, and then its own, are sent', async () => {
        const world = await room('homed');
        (world.behavior as any).isSendingArrival = true;
        await arriveAndStepAway(world);
        await world.run(40);
        expect((world.behavior as any).getGuide()).not.toBeNull();
        expect(world.arrivals).toEqual([]);

        (world.behavior as any).isSendingArrival = false;
        await world.run(1);
        expect(world.arrivals).toEqual(['Stage']);
        expect((world.behavior as any).getGuide()).toBeNull();
    });

    it('refuses to take someone else while on the way, leaving the trip as it was', async () => {
        const world = await room('homed');
        addSara(world, { x: 200, y: 480 });
        await world.lead(STAGE);
        await world.run(2);
        const trip = (world.behavior as any).getGuide();
        const sent = world.sent.length;

        await expect(world.lead({ x: 1200, y: 800 }, { by: 3 })).rejects.toThrow(
            'You are already taking someone else to Stage. Tell them you can take them once you are done.'
        );

        expect(world.sent).toHaveLength(sent);
        expect((world.behavior as any).getGuide()).toBe(trip);
        expect(world.bot.getIsFollowingPath()).toBe(true);
        await world.run(13);
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ARRIVED]);
        expect(toStage(world.at())).toBeLessThan(60);
    });

    it('lets its owner take it elsewhere mid-trip, telling the first person why', async () => {
        const world = await room('homed');
        homeOfFriend(world);
        await world.lead(STAGE);
        await world.run(2);

        // They ask it in the chat, so they are in its bubble
        (world.behavior as any).engagedWithUsers.set(2, { spaceName: 's#1' });
        await world.lead({ x: 1200, y: 800 }, { by: 2 });

        expect(world.words()).toContain('Friend needs me, sorry!');
        expect(world.trips().map((trip) => [trip.person, trip.state, trip.reason])).toEqual([
            [1, GuideTripState.GUIDE_GOING, GuideTripReason.GUIDE_NO_REASON],
            [1, GuideTripState.GUIDE_LEFT, GuideTripReason.GUIDE_CALLED_BACK],
            [2, GuideTripState.GUIDE_GOING, GuideTripReason.GUIDE_NO_REASON],
        ]);
    });

    /** They let go of the follow and stand this far to the side of it, still in its bubble. */
    const standAside = async (world: Awaited<ReturnType<typeof room>>, away: number) => {
        await world.lead(STAGE);
        await world.run(2);
        await world.letGo();
        const beside = (gap: number) => (world.asker.position = { x: world.at().x, y: world.at().y + gap });
        beside(away);
        await world.run(5);
        expect(world.requests()).toHaveLength(1);
        return beside;
    };

    it('leaves someone who stepped aside alone, until the waiting time ends it', async () => {
        const world = await room('homed');
        const beside = await standAside(world, 80);
        beside(100);
        await world.run(20);

        expect(world.requests()).toHaveLength(1);
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_WAITING]);

        await world.run(8);
        expect(world.trips().at(-1)).toMatchObject({ reason: GuideTripReason.GUIDE_WAITED });
    });

    it('goes on once someone who stepped aside comes closer', async () => {
        const world = await room('homed');
        const beside = await standAside(world, 100);
        beside(60);
        await world.run(2);

        expect(world.requests()).toHaveLength(2);
        expect(world.states().at(-1)).toBe(GuideTripState.GUIDE_GOING);
    });

    it('goes on once they are a tile from it, however little closer that is', async () => {
        const world = await room('homed');
        const beside = await standAside(world, 40);
        beside(31);
        await world.run(2);

        expect(world.requests()).toHaveLength(2);
        expect(world.states().at(-1)).toBe(GuideTripState.GUIDE_GOING);
    });

    it.each([
        ['shift 8px closer', 100, 92],
        ['shift 8px closer from just over a tile', 46, 38],
        ['stand within a tile without coming closer', 30, 30],
    ])('does not take someone who let go for coming back when they %s', async (_how, from, to) => {
        const world = await room('homed');
        const beside = await standAside(world, from);
        beside(to);
        await world.run(3);

        expect(world.requests()).toHaveLength(1);
        expect(world.states().at(-1)).toBe(GuideTripState.GUIDE_WAITING);
    });

    it.each([30, 100])('keeps going once "Keep going" has walked them onto it from %spx', async (away) => {
        const world = await room('homed');
        const beside = await standAside(world, away);
        beside(0);
        await world.run(2);

        expect(world.requests()).toHaveLength(2);
        expect(world.states().at(-1)).toBe(GuideTripState.GUIDE_GOING);
    });

    /** The next look for a way answers only when told to, and finds none. */
    const slowDeadEnd = (world: Awaited<ReturnType<typeof room>>) => {
        let fail: () => void = () => undefined;
        const answer = new Promise<boolean>((resolve) => (fail = () => resolve(false)));
        vi.spyOn(world.bot, 'moveToWithPathfinding').mockImplementationOnce(() => answer);
        return async () => {
            fail();
            await vi.advanceTimersByTimeAsync(5);
        };
    };
    const pressStop = (world: Awaited<ReturnType<typeof room>>, tripId: string) =>
        world.deliver({
            $case: 'guideAnswerMessage',
            guideAnswerMessage: { guide: BOT_ID, tripId, answer: GuideAnswer.GUIDE_STOP },
        });

    it('says no more when Stop comes while it looks for its way', async () => {
        const world = await room('homed');
        const noWay = slowDeadEnd(world);
        const lead = world.bot.leadPersonToTarget(
            { userId: 1, arabic: false, tripId: 'offer-1' },
            { type: 'area', name: 'Stage', position: { ...STAGE } }
        );
        const outcome = lead.then(
            () => 'quiet',
            () => 'no way'
        );
        await pressStop(world, 'offer-1');
        await noWay();

        expect(await outcome).toBe('quiet');
        expect(world.states()).toEqual([GuideTripState.GUIDE_ENDED]);
        expect(world.words()).toEqual([]);
        expect(world.requests()).toEqual([]);
    });

    it('says no more when Stop comes while it looks for the way on from the asker', async () => {
        const world = await room('homed');
        world.asker.position = { x: 800, y: 480 };
        (world.behavior as any).engagedWithUsers.clear();
        await world.lead(STAGE, { tripId: 'offer-1' });
        await world.run(1);
        const noWay = slowDeadEnd(world);
        // They come up to it
        world.asker.position = { x: world.at().x + 40, y: world.at().y };
        await world.run(0.2);
        await pressStop(world, 'offer-1');
        await noWay();

        expect(world.states()).toEqual([GuideTripState.GUIDE_COMING, GuideTripState.GUIDE_ENDED]);
        expect(world.words()).toEqual([]);
    });

    it('goes on with the trip when a settings save rebuilds its behavior', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(3);
        const rebuilt: any = new HomedBrickBehavior({ type: 'idle', responseRadius: 0, greetingMessages: [] } as never);
        const arrivals: string[] = [];
        rebuilt.sendAreaArrivalMessage = async (place: string) => void arrivals.push(place);
        world.bot.setBehavior(rebuilt);
        world.behavior = rebuilt;
        await world.run(15);

        expect(toStage(world.at())).toBeLessThan(60);
        expect(world.states()).toEqual([GuideTripState.GUIDE_GOING, GuideTripState.GUIDE_ARRIVED]);
        expect(arrivals).toEqual(['Stage']);
    });

    it('still knows who is in its bubble when a settings save rebuilds it once there', async () => {
        const world = await room('homed');
        await world.lead(STAGE);
        await world.run(15);
        const sara = addSara(world, { x: 1300, y: 800 });
        const rebuilt: any = new HomedBrickBehavior({ type: 'idle', responseRadius: 0, greetingMessages: [] } as never);
        world.bot.setBehavior(rebuilt);
        world.behavior = rebuilt;
        await world.run(45);

        expect(toStage(world.at())).toBeLessThan(60);
        await expect(world.bot.summonToPlayer(sara.uuid, sara.position)).rejects.toMatchObject({ withYou: false });

        world.following = false;
        world.obeys = false;
        world.asker.position = { x: world.at().x - 160, y: world.at().y };
        rebuilt.onSpaceUserLeft('s#1', 1);
        await world.run(28);
        expect(rebuilt.getGuide()).not.toBeNull();
        await world.run(3);
        expect(rebuilt.getGuide()).toBeNull();
        await world.run(40);
        expect(toHome(world.at())).toBeLessThan(60);
    });
});
