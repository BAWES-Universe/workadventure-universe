import { describe, expect, it, vi } from 'vitest';
import { saidNotices } from '../server/ReportDelivery';
import { deliverDiscoverNotice, type NoticeSaid } from '../server/DiscoverNotices';

const offered = {
    key: 'a'.repeat(64),
    botId: 'brick-1',
    address: '@sara:example.test',
    room: '!made:example.test',
    artifactId: 'page-1',
    version: 2,
    reason: 'secret_found',
    title: 'Sky Harbor',
};

function orbit(notice: object | null = offered) {
    return vi.fn((body: { action: string }) => Promise.resolve(body.action === 'claim' ? { notice: notice as typeof offered | null } : {}));
}
const done = (calls: ReturnType<typeof orbit>) => calls.mock.calls.filter(([body]) => body.action === 'done').length;

describe('the Brick message about a page that is not on Discover', () => {
    it('says the drawn words once, in the chat the page was made in, and keeps which page it is about', async () => {
        const calls = orbit();
        const say = vi.fn().mockResolvedValue({ ok: true } satisfies NoticeSaid);
        const said = saidNotices();
        await deliverDiscoverNotice(calls, say, said);
        const [botId, address, words, key, extra] = say.mock.calls[0];
        expect([botId, address, key]).toEqual(['brick-1', '@sara:example.test', offered.key]);
        expect(words).toContain(
            'Sky Harbor isn’t on Discover. It may contain a password or key, and anyone with the link could find it.'
        );
        expect(extra).toMatchObject({
            room: '!made:example.test',
            discover: { v: 1, artifact: 'page-1', version: 2, reason: 'secret_found', title: 'Sky Harbor' },
        });
        expect(extra.kept).toContain('page-1');
        expect(done(calls)).toBe(1);
        // Orbit offering it again (its answer was lost) is only acknowledged
        await deliverDiscoverNotice(calls, say, said);
        expect(say).toHaveBeenCalledTimes(1);
        expect(done(calls)).toBe(2);
    });

    it('names no room for a page made nearby, and says nothing where there is no private chat', async () => {
        const calls = orbit({ ...offered, room: undefined, reason: 'policy_scam' });
        const say = vi.fn().mockResolvedValue({ ok: false, reason: 'no_chat' } satisfies NoticeSaid);
        await deliverDiscoverNotice(calls, say, saidNotices());
        expect(say).toHaveBeenCalledTimes(1);
        expect(say.mock.calls[0][4].room).toBeUndefined();
        expect(done(calls)).toBe(1);
    });

    it('uses their chat with the Brick when the one it was made in is gone', async () => {
        const calls = orbit();
        const say = vi
            .fn()
            .mockResolvedValueOnce({ ok: false, reason: 'origin_gone' })
            .mockResolvedValue({ ok: true });
        await deliverDiscoverNotice(calls, say, saidNotices());
        expect(say).toHaveBeenCalledTimes(2);
        expect(say.mock.calls[1][4].room).toBeUndefined();
        expect(done(calls)).toBe(1);
    });

    it('leaves it for later when it cannot tell, and deals with one it cannot put into words', async () => {
        const calls = orbit();
        await deliverDiscoverNotice(calls, vi.fn().mockResolvedValue({ ok: false, reason: 'unsure' }), saidNotices());
        await deliverDiscoverNotice(calls, vi.fn().mockRejectedValue(new Error('down')), saidNotices());
        expect(done(calls)).toBe(0);
        const say = vi.fn();
        // Not acknowledged, they would be offered for ever and hold up the ones behind them
        const unknown = orbit({ ...offered, reason: 'something_new' });
        const untitled = orbit({ ...offered, title: 'two\nlines' });
        await deliverDiscoverNotice(unknown, say, saidNotices());
        await deliverDiscoverNotice(untitled, say, saidNotices());
        expect([done(unknown), done(untitled)]).toEqual([1, 1]);
        await deliverDiscoverNotice(vi.fn().mockRejectedValue(new Error('404')), say, saidNotices());
        expect(say).not.toHaveBeenCalled();
    });
});
