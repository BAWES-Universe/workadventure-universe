import { describe, expect, it, afterEach, vi } from 'vitest';
import { LIVE_ID, LiveWords, visiblePrefix } from '../server/LiveWords';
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
    const turn = service.start('violet', 'cove', 'scout', () => alone)!;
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
        expect(mine[0].body).toBe('Three');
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
        expect(service.start('violet', 'cove', 'scout', () => false)).toBeUndefined();
        next('Hello ');
        joined();
        next('everyone');
        expect(mine.map((packet) => packet.state)).toEqual(['writing', 'clear']);
        expect(other).toHaveLength(0);
    });
    it('stops on the first word only for this person, this Brick and this chat', () => {
        const { next, service, turn, mine } = chat();
        next('Hello ');
        const id = mine[0].replyId;
        turn.append('pending', () => false);
        expect(service.stop('indigo', 'cove', 'scout', id)).toBe(false);
        expect(service.stop('violet', 'dock', 'scout', id)).toBe(false);
        expect(service.stop('violet', 'cove', 'ember', id)).toBe(false);
        expect(service.stop('violet', 'cove', 'scout', id)).toBe(true);
        expect(turn.controller.signal.aborted).toBe(true);
        next('after');
        expect(turn.commit('unwanted')).toEqual({});
        expect(mine.map((p) => p.body)).toEqual(['Hello', '']);
        expect(mine[1].state).toBe('stopped');
        expect(service.stop('violet', 'cove', 'scout', id)).toBe(false);
    });
    it('clears pending words at a tool boundary, then allows only the new round', () => {
        const { turn, next, mine } = chat();
        next('Checking ');
        turn.append('discarded', () => false);
        turn.reset();
        next('Available ');
        const field = turn.commit('Available today.');
        expect(mine.map((p) => p.body)).toEqual(['Checking', '', 'Available', 'Available today.']);
        expect(field[LIVE_ID]).not.toBe(mine[0].replyId);
    });
    it('never flushes unchecked or failed words', () => {
        const { turn, next, mine } = chat();
        turn.append('A claim still under review.', () => true);
        vi.runAllTimers();
        next('and more');
        expect(mine).toEqual([]);
        turn.reset();
        next('Hello ');
        turn.finish(false);
        expect(mine[mine.length - 1].state).toBe('clear');
    });
    it('no preview for another tab after a disconnect, no cancellation of the real answer', () => {
        const { turn, service, next, mine, disconnect } = chat();
        next('مرحبا ');
        disconnect();
        expect(service.start('violet', 'cove', 'scout', () => true)).toBeUndefined();
        const again = vi.fn(() => true);
        service.listen('violet', 'cove', 'scout', again);
        next('هناك');
        turn.commit('مرحبا هناك');
        expect(turn.stopped).toBe(false);
        expect(again).not.toHaveBeenCalled();
        expect(mine).toHaveLength(1);
    });
    it('clears a displaced reader even if the next tool reset has no saved event', () => {
        const { service, turn, next, mine, disconnect } = chat();
        next('First ');
        const second = vi.fn(() => true);
        service.listen('violet', 'cove', 'scout', second);
        expect(mine.map((p) => p.state)).toEqual(['writing', 'clear']);
        expect(service.stop('violet', 'cove', 'scout', mine[0].replyId)).toBe(false);
        disconnect();
        turn.reset();
        next('After ');
        turn.finish(false);
        expect(second).not.toHaveBeenCalled();
        const fresh = service.start('violet', 'cove', 'scout', () => true)!;
        fresh.append('New ', () => false);
        vi.advanceTimersByTime(BATCH_INTERVAL_MS);
        expect(second).toHaveBeenCalledOnce();
        fresh.finish(false);
    });
    it('a reader failure never fails the reply', () => {
        const { service } = chat();
        service.listen('violet', 'cove', 'scout', () => {
            throw Error('offline');
        });
        const next = service.start('violet', 'cove', 'scout', () => true)!;
        next.append('Testing ', () => false);
        vi.runAllTimers();
        expect(next.commit('Testing again')).toEqual({});
        expect(next.stopped).toBe(false);
    });
});
