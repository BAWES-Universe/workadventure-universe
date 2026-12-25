/** The card before a button that pays or sends is pressed: the real approvals, a pretend Orbit and chat. */
import { describe, expect, it, vi } from 'vitest';
import { cardWords } from '../../mcp/ApprovalCard';
import { handsClickEntry, HandsClicks, handsClickWords, HANDS_CLICK_SERVER, HANDS_CLICK_TOOL, type ClickCards } from '../../mcp/HandsClickCard';
import type { HeldClick } from '../../ai/hands/types';

const click: HeldClick = { kind: 'pay', what: 'Pay now', where: 'https://shop.test/cart', total: ['KD 12.000'], filled: [['Name', 'Sam']] };
const place = { botId: 'b', roomId: '!dm:x', person: { uuid: 'u' } };

const cards = (shown = true) => {
    const asked: Record<string, unknown>[] = [];
    const close = vi.fn(async () => {});
    const made: ClickCards = {
        ask: async (input) => {
            asked.push(input.args);
            return shown ? close : null;
        },
    };
    return { made, asked, close };
};

describe('the card before a press', () => {
    it('says the button, the page, the amounts and what is filled in, in one line each', () => {
        const words = cardWords(
            HANDS_CLICK_TOOL,
            undefined,
            { ...click, what: 'Pay\n\u202enow' } as unknown as Record<string, unknown>,
            undefined,
            undefined,
            HANDS_CLICK_SERVER,
        );
        expect(words.title).toBe('Pay with this button?');
        expect(words.lines.map((l) => l.label)).toEqual(['Button', 'Page', 'Amounts', 'Name']);
        expect(words.lines[0].text).toBe('“Pay now”');
        expect(handsClickWords({ kind: 'send', what: 'x', where: 'y' }).title).toBe('Send with this button?');
        expect(handsClickEntry('b').serverId).toBe(HANDS_CLICK_SERVER);
    });

    it('waits for the tap, and each press is its own question', async () => {
        const c = cards();
        const clicks = new HandsClicks(() => c.made);
        const over = new AbortController();
        const first = clicks.approve(place, click, over.signal);
        const second = clicks.approve(place, click, over.signal);
        await new Promise((r) => setTimeout(r, 5));
        expect(c.asked[0].ask).not.toBe(c.asked[1].ask);
        expect(clicks.answer(c.asked[1], false)).toBe(true);
        expect(clicks.answer(c.asked[0], true)).toBe(true);
        expect(await first).toBe(true);
        expect(await second).toBe(false);
        // A second tap, or one after a restart, finds no question
        expect(clicks.answer(c.asked[0], true)).toBe(false);
        expect(c.close).not.toHaveBeenCalled();
    });

    it('takes the card down when the question is over, and a late tap presses nothing', async () => {
        const c = cards();
        const clicks = new HandsClicks(() => c.made);
        const over = new AbortController();
        const answer = clicks.approve(place, click, over.signal);
        await new Promise((r) => setTimeout(r, 5));
        over.abort();
        expect(await answer).toBe(false);
        expect(c.close).toHaveBeenCalledOnce();
        expect(clicks.answer(c.asked[0], true)).toBe(false);
    });

    it('is null when no card could be shown', async () => {
        expect(await new HandsClicks(() => cards(false).made).approve(place, click, new AbortController().signal)).toBeNull();
    });
});
