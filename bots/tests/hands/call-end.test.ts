import { expect, it, vi } from 'vitest';
vi.mock('../../../libs/messages/src/ts-proto-generated/messages', () => ({}));
vi.mock('@workadventure/messages', () => new Proxy({ __esModule: true }, { get: (t: any, k) => (k in t ? t[k] : k === 'then' ? undefined : {}), has: () => true }) as never);
it('W4 how a call ended is right for the results the tools really give', async () => {
    const { appCallEnd } = await import('../../ai/AIService');
    expect(appCallEnd([{ success: false, error: 'Could not save it' }])).not.toBe('done');
    expect(appCallEnd([{ error: 'That did not work' }])).not.toBe('done');
    expect(appCallEnd([{ success: true }])).toBe('done');
});
