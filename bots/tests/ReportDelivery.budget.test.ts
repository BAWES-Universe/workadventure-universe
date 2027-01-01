import { expect, it, vi } from 'vitest';
import { AdminApiService } from '../server/AdminApiService';
import { deliverBudgetWarnings, saidNotices } from '../server/ReportDelivery';

const message = {
    key: `budget-${'a'.repeat(40)}`,
    botId: 'brick-1',
    address: '@boss:example.test',
    text: '**Speaking: about 2 days left.**',
};
const claimed = () =>
    vi.fn(async (body: object) => ((body as { action: string }).action === 'claim' ? { messages: [message] } : {}));

it('says a waiting warning to that person from their Brick, under its own key, then reports it sent', async () => {
    const work = claimed();
    const say = vi.fn().mockResolvedValue(true);
    await deliverBudgetWarnings(work, say, saidNotices());
    expect(say).toHaveBeenCalledWith('brick-1', '@boss:example.test', message.text, message.key);
    expect(work.mock.calls.map(([body]) => body)).toEqual([{ action: 'claim' }, { action: 'sent', key: message.key }]);
});

it('never says it twice when the report back was lost', async () => {
    const said = saidNotices();
    const say = vi.fn().mockResolvedValue(true);
    const work = claimed();
    work.mockImplementationOnce(async () => ({ messages: [message] })).mockRejectedValueOnce(new Error('lost'));
    await deliverBudgetWarnings(work, say, said);
    await deliverBudgetWarnings(work, say, said);
    expect(say).toHaveBeenCalledTimes(1);
    expect(work.mock.calls.filter(([body]) => (body as { action: string }).action === 'sent')).toHaveLength(2);
});

it('reports nothing sent when the chat did not take it, so Orbit offers it again', async () => {
    const work = claimed();
    for (const say of [vi.fn().mockResolvedValue(false), vi.fn().mockRejectedValue(new Error('no chat'))])
        await deliverBudgetWarnings(work, say, saidNotices());
    expect(work.mock.calls.map(([body]) => body)).toEqual([{ action: 'claim' }, { action: 'claim' }]);
});

it('says nothing when Orbit cannot be asked, or answers with something else', async () => {
    const say = vi.fn().mockResolvedValue(true);
    await deliverBudgetWarnings(vi.fn().mockRejectedValue(new Error('404')), say, saidNotices());
    await deliverBudgetWarnings(vi.fn().mockResolvedValue({}), say, saidNotices());
    await deliverBudgetWarnings(
        vi.fn().mockResolvedValue({
            messages: [
                { ...message, key: 'b'.repeat(64) },
                { ...message, address: '' },
                { ...message, text: ' ' },
                { ...message, address: [message.address] },
                { ...message, botId: 1 },
                { ...message, key: [message.key] },
            ],
        }),
        say,
        saidNotices()
    );
    expect(say).not.toHaveBeenCalled();
});

it('relays Orbit’s bilingual text unchanged and retries a lost acknowledgement on another bot server', async () => {
    const orbit = new AdminApiService('http://orbit.test', 'admin-token');
    const text = '**Speaking: about 2 days left.**\n\n**التحدث: بقي يومان تقريبًا.**';
    const claim = { data: { messages: [{ ...message, text }] } };
    const post = vi.fn().mockResolvedValueOnce(claim).mockRejectedValueOnce(new Error('lost'))
        .mockResolvedValueOnce(claim).mockResolvedValueOnce({ data: { ok: true } });
    Object.assign(orbit, { brickCall: post });
    const say = vi.fn().mockResolvedValue(true);
    const store = new Map<string, string>();
    const redis = {
        hGetAll: vi.fn(async (key: string) => store.has(key) ? { at: store.get(key) as string } : {}),
        hSet: vi.fn(async (key: string, field: string, value: string) => { store.set(key, value); return 1; }),
        expire: vi.fn().mockResolvedValue(true),
    };
    for (let i = 0; i < 2; i++) {
        await deliverBudgetWarnings((body) => orbit.budgetWarnings(body), say, saidNotices(() => redis));
    }
    expect(say).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledWith(message.botId, message.address, text, message.key);
    const oneAttempt = [
        ['post', 'api/bricks/budget-warnings', { action: 'claim' }],
        ['post', 'api/bricks/budget-warnings', { action: 'sent', key: message.key }],
    ];
    expect(post.mock.calls).toEqual([...oneAttempt, ...oneAttempt]);
});
