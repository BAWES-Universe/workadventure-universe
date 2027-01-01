import { describe, expect, it, vi } from 'vitest';
import {
    BRICK_CARD_KEY,
    BrickTellings,
    brickTellingOf,
    type BrickTelling,
    type BrickTellingsApi,
    type TellingSpeaker,
} from '../server/BrickTellings';
import { instantToolsNote } from '../ai/InstantTools';

const telling: BrickTelling = {
    id: 't-1',
    matrixUserId: '@boss:chat.test',
    botIds: ['brick-a', 'brick-b'],
    text: 'Instant Apps are resting.',
    card: { buttons: [{ label: 'Try again now', href: '#status' }] },
};
const quiet = { warn: vi.fn() };

function round(answers: Array<{ ok: true } | { ok: false; reason: string }>) {
    const api: BrickTellingsApi = {
        tellings: vi.fn(async () => [telling]),
        keepTelling: vi.fn(async () => undefined),
    };
    const say = vi.fn<TellingSpeaker['say']>();
    for (const answer of answers) say.mockResolvedValueOnce(answer);
    return {
        api,
        say,
        run: () => new BrickTellings(api, { say }, quiet).round(),
    };
}

describe('what Orbit keeps for a Brick to tell', () => {
    it('is said in the chat with the card, once, and confirmed', async () => {
        const { api, say, run } = round([{ ok: true }]);
        expect(await run()).toBe(1);
        expect(say).toHaveBeenCalledWith('brick-a', '@boss:chat.test', telling.text, 'tell-t-1', {
            content: { [BRICK_CARD_KEY]: telling.card },
        });
        expect(api.keepTelling).toHaveBeenCalledWith('t-1', { said: true });
    });

    it('goes to the next Brick when the first has no chat with them', async () => {
        const { api, say, run } = round([{ ok: false, reason: 'no_chat' }, { ok: true }]);
        await run();
        expect(say.mock.calls.map((call) => call[0])).toEqual(['brick-a', 'brick-b']);
        expect(api.keepTelling).toHaveBeenCalledWith('t-1', { said: true });
    });

    it('is left for later when it is not known whether it went, and never said by a second Brick', async () => {
        const { api, say, run } = round([{ ok: false, reason: 'unsure' }]);
        await run();
        expect(say).toHaveBeenCalledTimes(1);
        expect(api.keepTelling).not.toHaveBeenCalled();
    });

    it('says why when no Brick can say it', async () => {
        const { api, run } = round([
            { ok: false, reason: 'no_chat' },
            { ok: false, reason: 'not_allowed' },
        ]);
        await run();
        expect(api.keepTelling).toHaveBeenCalledWith('t-1', {
            said: false,
            why: 'not_allowed',
        });
    });

    it('keeps only buttons to a place in Universe or a secure address', () => {
        const read = brickTellingOf({
            ...telling,
            card: { buttons: [{ label: 'x', href: 'javascript:alert(1)' }] },
        });
        expect(read?.card).toBeNull();
        expect(brickTellingOf({ ...telling, botIds: [] })).toBeNull();
    });

    it('a Brick knows when Instant Apps are resting', () => {
        const note = instantToolsNote({
            ready: false,
            reason: 'paused',
            tools: [],
        });
        expect(note).toContain('resting');
        expect(note).not.toContain('instant_app_');
    });
});
