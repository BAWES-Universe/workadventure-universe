/**
 * A turn that answers words said out loud stays one (the voice rule of 24 Dec 2026): through the line it waited in, the other
 * words answered with it, and a correction of its answer. It is what holds an action that can't be undone, never a clock.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { inAloudTurn, turnSaidAloud } from '../client/AloudTurn';
import { BaseBehavior } from '../behaviors/BaseBehavior';
import type { BehaviorConfig } from '../behaviors/BaseBehavior';
import { AIService } from '../ai/AIService';

class Behavior extends BaseBehavior {
    /** What each generated answer was told of its turn. */
    seen: Array<{ words: string; aloud: boolean }> = [];
    private finish: Array<() => void> = [];
    constructor() {
        super({} as BehaviorConfig);
    }
    update(): void {}
    onChatMessage(): Promise<void> {
        return Promise.resolve();
    }
    getConversationMemory(): any {
        return null;
    }
    generateAIResponseStream(_space: string, _sender: number, message: string): Promise<void> {
        return this.generator(message)();
    }
    private generator(words: string) {
        // Read after an await inside the generation, as a tool call is
        return async () => {
            await new Promise<void>((resolve) => this.finish.push(resolve));
            this.seen.push({ words, aloud: turnSaidAloud() });
        };
    }
    say(words: string, aloud: boolean) {
        return inAloudTurn(aloud, () => this.safeGenerateResponse('space', 7, words, words, 'b1', this.generator(words)));
    }
    async answer(): Promise<void> {
        await vi.waitFor(() => expect(this.finish.length).toBeGreaterThan(0));
        this.finish.shift()!();
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('words said out loud, through the turn', () => {
    it('keeps a queued spoken line spoken, and a queued typed line typed, whatever turn lets them through', async () => {
        for (const [first, second] of [[false, true], [true, false]]) {
            const b = new Behavior();
            void b.say('one', first);
            await vi.waitFor(() => expect(b['activeConversations'].get(7)?.isGenerating).toBe(true));
            await b.say('two', second);
            await b.answer();
            await b.answer();
            expect(b.seen).toEqual([{ words: 'one', aloud: first }, { words: 'two', aloud: second }]);
        }
    });

    it('answers words that waited together as spoken when any of them was', async () => {
        const b = new Behavior();
        void b.say('one', false);
        await vi.waitFor(() => expect(b['activeConversations'].get(7)?.isGenerating).toBe(true));
        await b.say('two', true);
        await b.say('three', false);
        await b.answer();
        await b.answer();
        expect(b.seen[1]).toEqual({ words: 'two\nthree', aloud: true });
    });

    it('keeps the corrected answer spoken when the answer it corrects was to spoken words', async () => {
        const b = new Behavior();
        b['classifyInterruption'] = async () => ({ action: 'update', message: '' });
        void b.say('send it to Ali', true);
        await vi.waitFor(() => expect(b['activeConversations'].get(7)?.isGenerating).toBe(true));
        void b.say('to Sara', false);
        await b.answer();
        await b.answer();
        expect(b.seen.find((entry) => entry.words === 'to Sara')).toEqual({ words: 'to Sara', aloud: true });
    });

    it('counts a spoken nearby line as said out loud where a tool is judged, and a typed one not', () => {
        const service = new AIService({ getMemory: () => undefined } as never, null!, '');
        const bot = { answersHeld: () => false };
        const said = () => service['saidOutLoud']('b1', 7, bot as never);
        expect(inAloudTurn(true, said)).toBe(true);
        expect(inAloudTurn(false, said)).toBe(false);
        expect(said()).toBe(false);
    });
});
