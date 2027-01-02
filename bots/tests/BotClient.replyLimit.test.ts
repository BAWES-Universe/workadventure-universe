/**
 * The reply limit card in nearby chat (#1159): sent to the one person who reached the limit, as a private event in the
 * bot's space, with the bot's own id and name so the game can draw the card.
 */
import { describe, expect, it, vi } from 'vitest';
import { BaseBehavior } from '../behaviors/BaseBehavior';
import { BotClient } from '../client/BotClient';

const SPACE = 'room-space';

function setup() {
    const bot = new BotClient({
        botId: 'bot-test',
        name: 'Nora',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
    });
    const send = vi.fn();
    Object.assign(bot as unknown as { send: unknown }, { send });
    return { bot, send, spaces: (bot as unknown as { spaces: Map<string, string> }).spaces };
}

const CARD = { limit: 'universe-ai', resetsAt: '2026-10-27T20:20:00.000Z', who: 'member' };

describe('BotClient reply limit card', () => {
    it('sends the card only to the person, in the space they talked in', () => {
        const { bot, send, spaces } = setup();
        spaces.set(SPACE, 'room-1_12');
        bot.sendReplyLimitCard(SPACE, 7, CARD);
        expect(send).toHaveBeenCalledWith({
            message: {
                $case: 'privateEvent',
                privateEvent: {
                    spaceName: SPACE,
                    receiverUserId: 'room-1_7',
                    spaceEvent: { event: { $case: 'botReplyLimit', botReplyLimit: { ...CARD, botId: 'bot-test', botName: 'Nora' } } },
                },
            },
        });
    });

    it('sends nothing for a space the bot is not in', () => {
        const { bot, send } = setup();
        bot.sendReplyLimitCard(SPACE, 7, CARD);
        expect(send).not.toHaveBeenCalled();
    });
});

describe('BotClient: hearing someone at their reply limit', () => {
    const atLimit = (cardWaits: boolean) => {
        const { bot, send, spaces } = setup();
        spaces.set(SPACE, 'room-1_12');
        const asked = vi.fn(() => cardWaits);
        Object.assign(bot as unknown as { behavior: unknown }, { behavior: { cardWaits: asked, replyLimitFor: async () => CARD } });
        return { heard: (bot as unknown as { atReplyLimit(space: string, playerId: number): Promise<boolean> }).atReplyLimit(SPACE, 7), send, asked };
    };

    it('still hears them while a card of theirs waits, so their yes or no lands', async () => {
        const { heard, send, asked } = atLimit(true);
        expect(await heard).toBe(false);
        expect(asked).toHaveBeenCalledWith(7, SPACE);
        expect(send).not.toHaveBeenCalled();
    });

    it('hears them three times for a card and then no more', async () => {
        const { bot, send, spaces } = setup();
        spaces.set(SPACE, 'room-1_12');
        Object.assign(bot as unknown as { behavior: unknown }, { behavior: { cardWaits: () => true, replyLimitFor: async () => CARD } });
        const heard = () => (bot as unknown as { atReplyLimit(space: string, playerId: number): Promise<boolean> }).atReplyLimit(SPACE, 7);
        expect([await heard(), await heard(), await heard(), await heard()]).toEqual([false, false, false, true]);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('does not hear them when no card waits', async () => {
        const { heard, send } = atLimit(false);
        expect(await heard).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
    });
});

describe('BaseBehavior: whether a card of a person waits', () => {
    const cardWaits = (person: { signedIn: boolean; identifier: string | null; name: string | null }) => {
        const waiting = vi.fn(() => true);
        const behaviour = { bot: { getBotId: () => 'b1', getPersonForArtifacts: () => person }, aiService: { cardWaits: waiting } };
        const answer = (BaseBehavior.prototype as unknown as { cardWaits: (...args: unknown[]) => boolean }).cardWaits.call(behaviour, 7, SPACE);
        return { answer, waiting };
    };

    it('asks for the signed-in person in that bubble', () => {
        const { answer, waiting } = cardWaits({ signedIn: true, identifier: 'uuid-sara', name: 'Sara' });
        expect(answer).toBe(true);
        expect(waiting).toHaveBeenCalledWith('b1', SPACE, { uuid: 'uuid-sara', name: 'Sara', playerId: 7 });
    });

    it('is not so for a guest, who is given no cards', () => {
        expect(cardWaits({ signedIn: false, identifier: 'guest-1', name: 'Visitor' }).answer).toBe(false);
    });
});
