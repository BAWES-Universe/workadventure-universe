import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseBehavior } from '../behaviors/BaseBehavior';
import type { BehaviorConfig } from '../behaviors/BaseBehavior';

class TestBehavior extends BaseBehavior {
    readonly send = vi.fn();
    readonly readSetting = vi.fn();
    constructor(config: BehaviorConfig = { type: 'idle' }) {
        super(config);
        this.bot = { sendStreamMessage: this.send } as unknown as NonNullable<typeof this.bot>;
        this.adminApiService = { getBotConfiguration: this.readSetting } as unknown as NonNullable<
            typeof this.adminApiService
        >;
        this.aiService = {
            isRestingLine: () => false,
            generateBotResponseStream: async function* () {
                yield await Promise.resolve({
                    reset: true,
                    toolNames: ['get_areas'],
                    toolSteps: [{ id: 'c1', doing: 'Get areas', done: 'Get areas', group: 'tool:get_areas' }],
                });
                yield { content: 'Here is a new answer.', done: true };
            },
        } as unknown as NonNullable<typeof this.aiService>;
        this.responseProcessor = {
            processResponse: () => ({ cleaned: 'Here is a new answer.', metrics: { repetitionScore: 0 } }),
        } as unknown as NonNullable<typeof this.responseProcessor>;
    }
    update(): void {}
    protected async generateAIResponseStream(): Promise<void> {}
    reply(botId: string, abortSignal?: AbortSignal) {
        return this.regenerateOnRepetition({
            botId,
            abortSignal,
            playerId: 1,
            playerMessage: 'Where can I read?',
            chatInstructions: 'Be helpful',
            aiProviderRef: 'deepseek',
            spaceName: 'same-room',
            context: '',
            processed: { cleaned: 'Old answer', metrics: { repetitionScore: 0.9 } } as Parameters<
                typeof this.regenerateOnRepetition
            >[0]['processed'],
            processedMessage: 'Old answer',
            fullMessage: 'Old answer',
            responseId: 'original',
            debugLabel: 'test',
        });
    }
}

/** What the bot sent as its steps line (#1545): the stream messages that carry the field. */
const stepsSent = (bot: TestBehavior) =>
    bot.send.mock.calls.filter((call) => call[8] !== undefined).map((call) => ({ text: call[4], isFinal: call[3], field: JSON.parse(call[8]) }));

afterEach(() => {
    vi.unstubAllEnvs();
    BaseBehavior.setToolCallsSettingStore(undefined);
});
describe('per-bot steps line in the shared response path', () => {
    it.each(['true', 'false'])('two bots in one room remain independent of debug logs (%s)', async (debug) => {
        vi.stubEnv('ENABLE_BOT_DEBUG', debug);
        const on = new TestBehavior();
        const off = new TestBehavior();
        on.readSetting.mockResolvedValue({ behaviorConfig: { showToolCalls: true } });
        off.readSetting.mockResolvedValue({ behaviorConfig: { showToolCalls: false } });
        await Promise.all([on.reply('bot-on'), off.reply('bot-off')]);
        expect(on.readSetting).toHaveBeenCalledWith('bot-on', 2000, { bricks: true });
        expect(off.readSetting).toHaveBeenCalledWith('bot-off', 2000, { bricks: true });
        expect(stepsSent(on)).toEqual([
            { text: 'Get areas…', isFinal: false, field: expect.objectContaining({ state: 'working', line: 'Get areas' }) },
            { text: 'Get areas', isFinal: true, field: expect.objectContaining({ state: 'done', line: 'Get areas' }) },
        ]);
        expect(on.send.mock.calls.flat().some((value) => String(value).includes('🔍'))).toBe(false);
        expect(stepsSent(off)).toEqual([]);
        expect(off.send).toHaveBeenCalledWith('same-room', expect.any(String), 'Here is a new answer.', false);
    });
    it.each([{}, { showToolCalls: 'true' }, null])(
        'a setting that is missing or not an explicit off shows the steps line (%j)',
        async (behaviorConfig) => {
            const bot = new TestBehavior({ type: 'idle', showToolCalls: false });
            bot.readSetting.mockResolvedValue({ behaviorConfig });
            await bot.reply('bot');
            expect(stepsSent(bot)).toHaveLength(2);
        }
    );
    it('only an explicit off hides it', async () => {
        const bot = new TestBehavior({ type: 'idle' });
        bot.readSetting.mockResolvedValue({ behaviorConfig: { showToolCalls: false } });
        await bot.reply('bot');
        expect(stepsSent(bot)).toEqual([]);
    });
    it('no answer from Orbit at all says nothing about the switch: a bot never read before shows its line (game #2173)', async () => {
        const bot = new TestBehavior();
        bot.readSetting.mockResolvedValue(null);
        await bot.reply('bot');
        expect(stepsSent(bot)).toHaveLength(2);
    });
    it('reads the switch again when tools are used, including a running bot switched off', async () => {
        const bot = new TestBehavior();
        bot.readSetting
            .mockResolvedValueOnce({ behaviorConfig: { showToolCalls: true } })
            .mockResolvedValueOnce({ behaviorConfig: { showToolCalls: false } });
        await bot.reply('bot');
        bot.send.mockClear();
        await bot.reply('bot');
        expect(bot.readSetting).toHaveBeenCalledTimes(2);
        expect(stepsSent(bot)).toEqual([]);
    });
    it('a settings read that fails shows the line, keeps the answer and says so in the log (game #2173)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const bot = new TestBehavior();
        bot.readSetting.mockRejectedValue(new Error('timeout of 2000ms exceeded'));
        await bot.reply('bot');
        expect(stepsSent(bot)).toHaveLength(2);
        expect(bot.send).toHaveBeenCalledWith('same-room', expect.any(String), 'Here is a new answer.', false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not read "Show app use" for bot bot (timeout of 2000ms exceeded)'));
        warn.mockRestore();
    });
    it('an explicit off stays off through a settings outage', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const bot = new TestBehavior();
        bot.readSetting.mockResolvedValueOnce({ behaviorConfig: { showToolCalls: false } });
        await bot.reply('bot');
        bot.send.mockClear();
        bot.readSetting.mockRejectedValueOnce(new Error('Orbit unavailable'));
        await bot.reply('bot');
        bot.send.mockClear();
        bot.readSetting.mockResolvedValueOnce(null);
        await bot.reply('bot');
        expect(stepsSent(bot)).toEqual([]);
        vi.restoreAllMocks();
    });
    it('the last value is kept for each bot apart: one bot\'s off never hides another bot\'s line', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const bot = new TestBehavior();
        bot.readSetting.mockResolvedValueOnce({ behaviorConfig: { showToolCalls: false } });
        await bot.reply('bot-off');
        bot.send.mockClear();
        bot.readSetting.mockRejectedValueOnce(new Error('Orbit unavailable'));
        await bot.reply('bot-other');
        expect(stepsSent(bot)).toHaveLength(2);
        vi.restoreAllMocks();
    });
    it('an off that was switched back on while Orbit answered is on again, and stays on through an outage', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const bot = new TestBehavior();
        bot.readSetting
            .mockResolvedValueOnce({ behaviorConfig: { showToolCalls: false } })
            .mockResolvedValueOnce({ behaviorConfig: { showToolCalls: true } })
            .mockRejectedValueOnce(new Error('Orbit unavailable'));
        await bot.reply('bot');
        bot.send.mockClear();
        await bot.reply('bot');
        expect(stepsSent(bot)).toHaveLength(2);
        bot.send.mockClear();
        await bot.reply('bot');
        expect(stepsSent(bot)).toHaveLength(2);
        vi.restoreAllMocks();
    });
    it('does not resume a canceled reply after the settings read', async () => {
        const bot = new TestBehavior();
        let complete: (value: unknown) => void = () => {};
        bot.readSetting.mockImplementation(
            () =>
                new Promise((resolve) => {
                    complete = resolve;
                })
        );
        const controller = new AbortController();
        const reply = bot.reply('bot', controller.signal);
        await vi.waitFor(() => expect(bot.readSetting).toHaveBeenCalled());
        controller.abort();
        complete({ behaviorConfig: { showToolCalls: true } });
        await reply;
        expect(stepsSent(bot)).toEqual([]);
        expect(bot.send.mock.calls.flat().some((value) => String(value).includes('Here is a new answer.'))).toBe(false);
    });
    it('creates no setting requests or timers while idle', () => {
        const timer = vi.spyOn(globalThis, 'setInterval');
        const bot = new TestBehavior();
        expect(bot.readSetting).not.toHaveBeenCalled();
        expect(timer).not.toHaveBeenCalled();
        timer.mockRestore();
    });
    describe('an explicit off through a restart of the bot server (game #2173)', () => {
        /** The shared store, as a map: what a restarted server finds again. */
        const sharedStore = (offBots: Set<string> = new Set()) => ({
            offBots,
            remember: vi.fn(async (botId: string, show: boolean) => (show ? offBots.delete(botId) : offBots.add(botId), true)),
            wasOff: vi.fn(async (botId: string) => offBots.has(botId)),
        });
        it('keeps the off Orbit gave, and a restarted server with Orbit down still hides the line', async () => {
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            const store = sharedStore();
            BaseBehavior.setToolCallsSettingStore(store);
            const before = new TestBehavior();
            before.readSetting.mockResolvedValue({ behaviorConfig: { showToolCalls: false } });
            await before.reply('brick');
            await vi.waitFor(() => expect(store.offBots.has('brick')).toBe(true));
            // The server restarts: a new process, nothing in memory, and Orbit is down
            const after = new TestBehavior();
            after.readSetting.mockRejectedValue(new Error('Orbit unavailable'));
            await after.reply('brick');
            expect(stepsSent(after)).toEqual([]);
            vi.restoreAllMocks();
        });
        it('a Brick that never had an explicit off shows the line after a restart with Orbit down', async () => {
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            BaseBehavior.setToolCallsSettingStore(sharedStore(new Set(['another-brick'])));
            const bot = new TestBehavior();
            bot.readSetting.mockRejectedValue(new Error('Orbit unavailable'));
            await bot.reply('brick');
            expect(stepsSent(bot)).toHaveLength(2);
            vi.restoreAllMocks();
        });
        it('an off that was turned back on is forgotten by the store, and a store that cannot be read changes nothing', async () => {
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            const store = sharedStore(new Set(['brick']));
            BaseBehavior.setToolCallsSettingStore(store);
            const bot = new TestBehavior();
            bot.readSetting.mockResolvedValue({ behaviorConfig: {} });
            await bot.reply('brick');
            await vi.waitFor(() => expect(store.offBots.has('brick')).toBe(false));
            store.wasOff.mockResolvedValue(undefined as unknown as boolean);
            const restarted = new TestBehavior();
            restarted.readSetting.mockRejectedValue(new Error('Orbit unavailable'));
            await restarted.reply('other');
            expect(stepsSent(restarted)).toHaveLength(2);
            vi.restoreAllMocks();
        });

        it("tells the store at every answer, so a switch another server cleared and turned off again is stored again", async () => {
            const store = sharedStore();
            BaseBehavior.setToolCallsSettingStore(store);
            const bot = new TestBehavior();
            bot.readSetting.mockResolvedValue({ behaviorConfig: { showToolCalls: false } });
            await bot.reply('brick');
            await vi.waitFor(() => expect(store.offBots.has('brick')).toBe(true));
            // Another bot server saw it on and cleared the store; then the owner turned it off again
            store.offBots.delete('brick');
            await bot.reply('brick');
            await vi.waitFor(() => expect(store.offBots.has('brick')).toBe(true));
        });
    });
});
