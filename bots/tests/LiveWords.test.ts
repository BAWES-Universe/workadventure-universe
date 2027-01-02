import { describe, expect, it, afterEach, vi } from 'vitest';
import { LIVE_ID, LiveWords, STOPPED_KEY, visiblePrefix } from '../server/LiveWords';
import { BATCH_INTERVAL_MS } from '../ai/StreamBatcher';
import { parseEmotionsFromResponse } from '../ai/EmotionParser';
import type { LiveWordsMessage } from '@workadventure/messages';

function chat() {
    vi.useFakeTimers();
    let alone = true;
    const service = new LiveWords();
    const mine: LiveWordsMessage[] = [];
    const other: LiveWordsMessage[] = [];
    const disconnect = service.listen('violet', 'cove', 'scout', (packet) => !!mine.push(packet));
    service.listen('indigo', 'cove', 'scout', (packet) => !!other.push(packet));
    const turn = service.start('violet', 'cove', 'scout', 'reply-1', () => alone)!;
    const next = (text: string) => {
        turn.append(text, () => false);
        vi.advanceTimersByTime(BATCH_INTERVAL_MS);
    };
    return {
        service,
        turn,
        mine,
        other,
        next,
        disconnect,
        joined: () => {
            alone = false;
        },
    };
}

afterEach(() => vi.useRealTimers());

describe('Live direct answers', () => {
    it('renders the post-processed text with one stable event id and no other reader', () => {
        const { turn, next, mine, other } = chat();
        const words = 'Three ideas.\n\n**One**: fewer scents.';
        const mark = '[EMOTION_UPDATE]{}[/EMOTION_UPDATE]';
        next('Three ');
        next('ideas.\n\n**One**: fewer scents.');
        for (const char of mark) next(char);
        const saved = parseEmotionsFromResponse(words + mark).cleanedResponse;
        const field = turn.commit(saved);
        turn.finish(true);
        expect(mine.length).toBeGreaterThan(0);
        // The empty one offers Stop before the first word
        expect(mine[0]).toEqual({ replyId: 'reply-1', state: 'writing', body: '' });
        expect(mine[1].body).toBe('Three');
        expect(field[LIVE_ID]).toBe('reply-1');
        expect(mine.every((packet) => packet.replyId === field[LIVE_ID] && !packet.body.includes('[EMO'))).toBe(true);
        expect(mine[mine.length - 1]).toEqual({ replyId: field[LIVE_ID], state: 'final', body: saved });
        expect(other).toEqual([]);
    });
    it('holds every split of internal marks, including a case-folding expansion', () => {
        for (const mark of ['[EMOTION_UPDATE]', '[Room_Card]']) {
            for (let at = 0; at <= mark.length; at++) expect(visiblePrefix('Straße ' + mark.slice(0, at))).toBe('Straße');
        }
        expect(visiblePrefix('Use [the guide]')).toBe('Use [the guide]');
    });
    it('refuses a group, and a membership change clears the one recipient before the next word', () => {
        const { next, service, joined, mine, other } = chat();
        expect(service.start('violet', 'cove', 'scout', 'reply-2', () => false)).toBeUndefined();
        next('Hello ');
        joined();
        next('everyone');
        expect(mine.map((packet) => packet.state)).toEqual(['writing', 'writing', 'clear']);
        expect(other).toHaveLength(0);
    });
    it('a stopped reply keeps the words that were shown, marked, under the same id', () => {
        const { next, turn, mine } = chat();
        next('Hello ');
        turn.append('not shown yet', () => false);
        expect(turn.words).toBe('Hello');
        const field = turn.commit(turn.words, true);
        turn.finish(true);
        expect(field).toEqual({ [LIVE_ID]: 'reply-1', [STOPPED_KEY]: true });
        expect(mine[mine.length - 1]).toEqual({ replyId: 'reply-1', state: 'stopped', body: 'Hello' });
    });
    it('a reply stopped before any word was shown leaves no words and no mark', () => {
        const { turn, mine } = chat();
        expect(turn.words).toBe('');
        expect(turn.commit('I saved the file.', true)).toEqual({});
        expect(mine.map((packet) => packet.state)).toEqual(['writing', 'clear']);
    });
    it('clears pending words at a tool boundary, then allows only the new round', () => {
        const { turn, next, mine } = chat();
        next('Checking ');
        turn.append('discarded', () => false);
        turn.reset();
        next('Available ');
        const field = turn.commit('Available today.');
        expect(mine.map((p) => [p.state, p.body])).toEqual([
            ['writing', ''],
            ['writing', 'Checking'],
            ['clear', ''],
            ['writing', ''],
            ['writing', 'Available'],
            ['final', 'Available today.'],
        ]);
        expect(field[LIVE_ID]).toBe('reply-1');
    });
    it('never flushes unchecked or failed words', () => {
        const { turn, next, mine } = chat();
        turn.append('A claim still under review.', () => true);
        vi.runAllTimers();
        next('and more');
        expect(mine.map((p) => p.body)).toEqual(['']);
        turn.reset();
        next('Hello ');
        turn.finish(false);
        expect(mine[mine.length - 1].state).toBe('clear');
    });
    it('no preview for another tab after a disconnect, no cancellation of the real answer', () => {
        const { turn, service, next, mine, disconnect } = chat();
        next('مرحبا ');
        disconnect();
        expect(service.start('violet', 'cove', 'scout', 'reply-2', () => true)).toBeUndefined();
        const again = vi.fn(() => true);
        service.listen('violet', 'cove', 'scout', again);
        next('هناك');
        turn.commit('مرحبا هناك');
        expect(again).not.toHaveBeenCalled();
        expect(mine).toHaveLength(2);
    });
    it('takes the words down again when the chat does not take the reply they were shown for', () => {
        const { turn, next, mine } = chat();
        next('Three ideas.');
        turn.commit('Three ideas.');
        turn.finish(false);
        expect(mine.map((packet) => packet.state).slice(-2)).toEqual(['final', 'clear']);
    });
    it('clears a displaced reader of final words too: it can no longer be told the chat refused them', () => {
        const { service, turn, next, mine } = chat();
        next('Three ideas.');
        turn.commit('Three ideas.');
        service.listen('violet', 'cove', 'scout', () => true);
        turn.finish(false);
        expect(mine.map((packet) => packet.state).slice(-2)).toEqual(['final', 'clear']);
    });
    it('clears a displaced reader even if the next tool reset has no saved event', () => {
        const { service, turn, next, mine, disconnect } = chat();
        next('First ');
        const second = vi.fn(() => true);
        service.listen('violet', 'cove', 'scout', second);
        expect(mine.map((p) => p.state)).toEqual(['writing', 'writing', 'clear']);
        disconnect();
        turn.reset();
        next('After ');
        turn.finish(false);
        expect(second).not.toHaveBeenCalled();
        const fresh = service.start('violet', 'cove', 'scout', 'reply-3', () => true)!;
        fresh.append('New ', () => false);
        vi.advanceTimersByTime(BATCH_INTERVAL_MS);
        expect(second).toHaveBeenCalledTimes(2);
        fresh.finish(false);
    });
    it('a reader failure never fails the reply', () => {
        const { service } = chat();
        service.listen('violet', 'cove', 'scout', () => {
            throw Error('offline');
        });
        const next = service.start('violet', 'cove', 'scout', 'reply-4', () => true)!;
        next.append('Testing ', () => false);
        vi.runAllTimers();
        expect(next.commit('Testing again')).toEqual({});
    });
});

describe('Live direct answers with several bot servers', () => {
    /** Two servers that hear each other; `sent` is what passed between them. */
    function servers() {
        vi.useFakeTimers();
        const holds = new LiveWords();
        const writes = new LiveWords();
        const sent: unknown[] = [];
        holds.relayThrough((message) => writes.heard(message));
        writes.relayThrough((message) => {
            sent.push(message);
            holds.heard(message);
        });
        return { holds, writes, sent };
    }

    it('shows the words in a tab open on another server, until that tab closes', () => {
        const { holds, writes, sent } = servers();
        const mine: LiveWordsMessage[] = [];
        const close = holds.listen('violet', 'cove', 'scout', (packet) => !!mine.push(packet));
        const turn = writes.start('violet', 'cove', 'scout', 'reply-1', () => true)!;
        turn.append('Three ', () => false);
        vi.advanceTimersByTime(BATCH_INTERVAL_MS);
        expect(mine.map((packet) => packet.body)).toEqual(['', 'Three']);
        expect(turn.words).toBe('Three');
        close();
        expect(writes.start('violet', 'cove', 'scout', 'reply-2', () => true)).toBeUndefined();
        expect(sent).toHaveLength(2);
    });

    it("closing a tab on one server keeps the one another server holds", () => {
        vi.useFakeTimers();
        const first = new LiveWords();
        const second = new LiveWords();
        const writes = new LiveWords();
        first.relayThrough((message) => writes.heard(message));
        second.relayThrough((message) => writes.heard(message));
        writes.relayThrough(() => undefined);
        const close = first.listen('violet', 'cove', 'scout', () => true);
        second.listen('violet', 'cove', 'scout', () => true);
        close();
        expect(writes.start('violet', 'cove', 'scout', 'reply-1', () => true)).toBeDefined();
    });

    it('lets go of a tab its server stopped speaking of, with nothing else happening there', () => {
        const { holds, writes } = servers();
        holds.listen('violet', 'cove', 'scout', () => true);
        vi.advanceTimersByTime(90_000);
        expect((writes as unknown as { elsewhere: Map<string, unknown> }).elsewhere.size).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('sends nothing between servers where no tab is open', () => {
        const { writes, sent } = servers();
        expect(writes.start('violet', 'cove', 'scout', 'reply-1', () => true)).toBeUndefined();
        expect(sent).toEqual([]);
    });
});

describe('a Stop while words wait to be shown', () => {
    it('shows nothing more, and keeps what was shown', () => {
        const { turn, next, mine } = chat();
        next('Three ');
        turn.append('ideas.', () => false);
        turn.freeze();
        vi.advanceTimersByTime(BATCH_INTERVAL_MS);
        turn.append(' More.', () => false);
        vi.advanceTimersByTime(BATCH_INTERVAL_MS);
        expect(turn.words).toBe('Three');
        expect(mine[mine.length - 1].body).toBe('Three');
    });
});
