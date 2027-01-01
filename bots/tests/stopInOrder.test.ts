/** The whole of stopping, with everything that can hang hanging, ends within the time the container is given to stop. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BotAPI } from '../server/BotAPI';
import { BotManager } from '../server/BotManager';
import { stopInOrder } from '../server/stopInOrder';
import { PersistentMemory } from '../memory/PersistentMemory';

describe('Stopping the bot server', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('ends within the container’s stop time when nothing it waits for ever finishes', async () => {
        const compose = readFileSync(join(__dirname, '..', '..', 'docker-compose.bots.yaml'), 'utf8');
        const allowed = Number(/stop_grace_period:\s*(\d+)s/.exec(compose)![1]) * 1000;
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const never = () => new Promise<never>(() => undefined);
        const manager = new BotManager({ isConfigured: () => false } as never, {} as never);
        const memory = new PersistentMemory({});
        vi.spyOn(memory, 'flushAllPendingSaves').mockImplementation(never);
        vi.spyOn(memory, 'keepForNextServer').mockImplementation(never);
        const inner = manager as never as { conversationMemory: unknown; botRegistry: unknown; bots: Map<string, unknown> };
        inner.conversationMemory = memory;
        inner.bots.set('b1', { client: { disconnect: never } });
        inner.botRegistry = { disconnect: never };
        // The API server's own limit, with a server that never closes
        const api = { server: { close: () => undefined, closeAllConnections: () => undefined } };
        vi.useFakeTimers();
        const began = Date.now();
        let took: number | undefined;
        void stopInOrder({
            router: { settle: never },
            bridge: { stop: never },
            purges: { stop: never },
            devices: { shutDown: never },
            api: { stop: () => BotAPI.prototype.stop.call(api as never) },
            bots: manager,
            reports: { sendUnconfirmedUsage: never },
        }).then(() => (took = Date.now() - began));
        for (let second = 0; second < 120 && took === undefined; second++) await vi.advanceTimersByTimeAsync(1000);

        expect(took).toBeDefined();
        expect(took).toBeLessThan(allowed);
    });

    it('waits for spoken turns under way before the API closes', async () => {
        const order: string[] = [];
        await stopInOrder({
            devices: {
                shutDown: async () => {
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    order.push('spoken turns');
                    return true;
                },
            },
            api: { stop: async () => void order.push('api') },
            bots: { saveMemoryBeforeStopping: async () => undefined, shutdown: async () => void order.push('bots') } as never,
            reports: { sendUnconfirmedUsage: async () => void order.push('reports') },
        });
        // Usage reports go after what can still make one has ended, and once more for a reply that ended while the Bricks stopped
        expect(order).toEqual(['spoken turns', 'api', 'reports', 'bots', 'reports']);
    });

    it('sends what a reply reported while the Bricks were stopping before the stop ends', async () => {
        const pending: string[] = [];
        const sent: string[] = [];
        await stopInOrder({
            bots: { saveMemoryBeforeStopping: async () => undefined, shutdown: async () => void pending.push('late reply') } as never,
            reports: { sendUnconfirmedUsage: async () => void sent.push(...pending.splice(0)) },
        });
        expect(sent).toEqual(['late reply']);
    });
});
