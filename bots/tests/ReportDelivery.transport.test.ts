import { beforeEach, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({ send: vi.fn(), transport: true }));
vi.mock('@sentry/node', () => ({ getClient: () => (sent.transport ? { getTransport: () => ({ send: sent.send }) } : undefined) }));

import { transmit } from '../server/ReportDelivery';

beforeEach(() => {
    sent.send.mockReset();
    sent.transport = true;
});

it('sends an event under its own key, and counts only a 2xx answer as delivered', async () => {
    sent.send.mockResolvedValueOnce({ statusCode: 200 }).mockResolvedValueOnce({ statusCode: 503 }).mockResolvedValueOnce({});
    const event = { event_id: 'a'.repeat(32), message: 'brick_report' };
    expect(await transmit(event)).toBe(true);
    expect(sent.send.mock.calls[0][0][0].event_id).toBe(event.event_id);
    expect(await transmit(event)).toBe(false);
    expect(await transmit(event)).toBe(false);
});

it('sends nothing for an event without a key, and never makes one up for a retry', async () => {
    expect(await transmit({ message: 'brick_report' })).toBe(false);
    expect(await transmit({ event_id: '', message: 'brick_report' })).toBe(false);
    expect(sent.send).not.toHaveBeenCalled();
});

it('sends nothing without a transport', async () => {
    sent.transport = false;
    expect(await transmit({ event_id: 'a'.repeat(32), message: 'brick_report' })).toBe(false);
    expect(sent.send).not.toHaveBeenCalled();
});
