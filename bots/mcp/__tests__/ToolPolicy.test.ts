/**
 * Tests for the reader of Orbit's tool policy (game #1656): how it parses an answer, keeps it for a few seconds, shares
 * one question between calls, and what it does when Orbit can't be asked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));

import axios from 'axios';
import { POLICY_FRESH_MS, POLICY_RETRY_MS, POLICY_STALE_OK_MS, ToolPolicySource, ToolPolicyUnavailable, parseServerPolicy } from '../ToolPolicy';

const get = vi.mocked(axios.get);
const ORBIT = { adminApiUrl: 'https://orbit.test', adminApiToken: 'admin-token' };

const answer = (overrides: Record<string, unknown> = {}) => ({
    data: {
        serverId: 's1',
        state: 'confirmed',
        policyRevision: 4,
        settings: { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'asksFirst', deletesOrSends: 'off' },
        tools: [
            { id: 't1', name: 'search', fingerprint: 'fp-1', heading: 'looksUp', suggestedHeading: 'looksUp', state: 'confirmed' },
            { id: 't2', name: 'remove', fingerprint: 'fp-2', heading: null, suggestedHeading: 'deletesOrSends', state: 'notConfirmedYet' },
        ],
        ...overrides,
    },
});

function sourceAt(clock: { now: number }, orbit: typeof ORBIT | null = ORBIT) {
    return new ToolPolicySource(() => orbit, () => clock.now);
}

beforeEach(() => {
    get.mockReset();
});

describe('parseServerPolicy', () => {
    it('keeps an exact read list and never widens a broken grant', () => {
        expect(parseServerPolicy('s1', answer({ lookOnly: 'app', readTools: ['search'] }).data)).toMatchObject({ lookOnly: 'app', readTools: ['search'] });
        for (const input of [{ lookOnly: 'universe' }, { lookOnly: 'unknown' }, { readTools: ['search'] }, { lookOnly: 'app', readTools: ['search', null] }]) {
            expect(parseServerPolicy('s1', answer(input).data)).toMatchObject({ lookOnly: 'universe', readTools: [] });
        }
    });
    it('does not use an old read on a failed dispatch policy fetch', async () => {
        const source = sourceAt({ now: 0 });
        get.mockResolvedValueOnce(answer()).mockRejectedValueOnce(new Error('offline'));
        await source.read('bot', 's1');
        await expect(source.fresh('bot', 's1')).rejects.toThrow('offline');
        expect(get).toHaveBeenCalledTimes(2);
    });
    it('reads the state, revision, settings and each tool', () => {
        const policy = parseServerPolicy('s1', answer().data)!;
        expect(policy.state).toBe('confirmed');
        expect(policy.policyRevision).toBe(4);
        expect(policy.settings.deletesOrSends).toBe('off');
        expect(policy.kind).toBe('tools');
        expect(policy.tools.get('search')).toEqual({ name: 'search', fingerprint: 'fp-1', heading: 'looksUp', suggestedHeading: 'looksUp', confirmed: true, setting: null });
        expect(policy.tools.get('remove')).toMatchObject({ heading: null, suggestedHeading: 'deletesOrSends', confirmed: false });
    });

    it("reads a ready-made App's grant as its actions: the kind, each action's words and its own choice", () => {
        const policy = parseServerPolicy(
            's1',
            answer({
                kind: 'appActions',
                tools: [
                    { id: 't1', name: 'GMAIL_FETCH_EMAILS', title: 'Fetch emails', fingerprint: 'a-1', heading: 'looksUp', state: 'confirmed', setting: null },
                    { id: 't2', name: 'GMAIL_REPLY_TO_THREAD', title: 'Reply to thread', fingerprint: 'a-2', heading: 'deletesOrSends', state: 'confirmed', setting: 'rightAway' },
                    { id: 't3', name: 'GMAIL_DELETE', fingerprint: 'a-3', heading: 'deletesOrSends', state: 'confirmed', setting: 'whenever' },
                ],
            }).data
        )!;
        expect(policy.kind).toBe('appActions');
        expect(policy.tools.get('GMAIL_FETCH_EMAILS')).toMatchObject({ title: 'Fetch emails', setting: null });
        expect(policy.tools.get('GMAIL_REPLY_TO_THREAD')).toMatchObject({ title: 'Reply to thread', setting: 'rightAway' });
        // A choice it does not know follows the heading
        expect(policy.tools.get('GMAIL_DELETE')!.setting).toBeNull();
    });

    it('reads a setting it does not know as asks first, the stricter reading', () => {
        const policy = parseServerPolicy('s1', answer({ settings: { looksUp: 'whenever' } }).data)!;
        expect(policy.settings).toEqual({ looksUp: 'asksFirst', makesNew: 'asksFirst', changesThings: 'asksFirst', deletesOrSends: 'asksFirst' });
    });

    it('skips a tool without a name or fingerprint, and a heading it does not know', () => {
        const policy = parseServerPolicy('s1', answer({ tools: [{ name: 'a' }, { fingerprint: 'x' }, { name: 'b', fingerprint: 'y', heading: 'does-everything', state: 'confirmed' }] }).data)!;
        expect([...policy.tools.keys()]).toEqual(['b']);
        expect(policy.tools.get('b')!.heading).toBeNull();
    });

    it('is nothing for an answer that is not a policy', () => {
        expect(parseServerPolicy('s1', null)).toBeNull();
        expect(parseServerPolicy('s1', { state: 'soon', policyRevision: 1, tools: [] })).toBeNull();
        expect(parseServerPolicy('s1', { state: 'confirmed', tools: [] })).toBeNull();
    });
});

describe('ToolPolicySource', () => {
    it('asks Orbit for the bot and server with the admin token', async () => {
        get.mockResolvedValue(answer());
        await sourceAt({ now: 1 }).read('bot 1', 's1');
        // `actions=1`: a ready-made App's grant comes as the App's own actions
        expect(get).toHaveBeenCalledWith('https://orbit.test/api/bots/bot%201/mcp-servers/s1/tools?actions=1', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer admin-token' }) }));
    });

    it('uses a fresh answer without asking again, and asks again once it is old', async () => {
        get.mockResolvedValue(answer());
        const clock = { now: 1_000 };
        const source = sourceAt(clock);
        await source.read('b', 's1');
        clock.now += POLICY_FRESH_MS - 1;
        await source.read('b', 's1');
        expect(get).toHaveBeenCalledTimes(1);
        clock.now += 2;
        await source.read('b', 's1');
        expect(get).toHaveBeenCalledTimes(2);
    });

    it('shares one question between calls made together', async () => {
        get.mockResolvedValue(answer());
        const source = sourceAt({ now: 1 });
        await Promise.all([source.read('b', 's1'), source.read('b', 's1'), source.read('b', 's1')]);
        expect(get).toHaveBeenCalledTimes(1);
    });

    it('keeps each bot and server apart', async () => {
        get.mockResolvedValue(answer());
        const source = sourceAt({ now: 1 });
        await source.read('b1', 's1');
        await source.read('b2', 's1');
        await source.read('b1', 's2');
        expect(get).toHaveBeenCalledTimes(3);
    });

    it('lets the last answer stand for a while when Orbit can not be asked, and not after', async () => {
        const clock = { now: 1_000 };
        const source = sourceAt(clock);
        get.mockResolvedValueOnce(answer());
        const first = await source.read('b', 's1');

        get.mockRejectedValue(new Error('down'));
        clock.now += POLICY_FRESH_MS + 1;
        expect(await source.read('b', 's1')).toBe(first);

        clock.now += POLICY_STALE_OK_MS;
        await expect(source.read('b', 's1')).rejects.toBeInstanceOf(ToolPolicyUnavailable);
    });

    it('does not make every call that follows wait for an Orbit that is not answering', async () => {
        const clock = { now: 1_000 };
        const source = sourceAt(clock);
        get.mockResolvedValueOnce(answer());
        const first = await source.read('b', 's1');
        get.mockClear();
        get.mockRejectedValue(new Error('down'));
        clock.now += POLICY_FRESH_MS + 1;
        expect(await source.read('b', 's1')).toBe(first);
        expect(get).toHaveBeenCalledTimes(1);
        // Calls right after use the earlier answer without asking
        clock.now += 1_000;
        expect(await source.read('b', 's1')).toBe(first);
        clock.now += 1_000;
        expect(await source.read('b', 's1')).toBe(first);
        expect(get).toHaveBeenCalledTimes(1);
        // The earlier answer still stops standing when it is too old, and is not made younger by failing
        clock.now += POLICY_STALE_OK_MS;
        await expect(source.read('b', 's1')).rejects.toBeInstanceOf(ToolPolicyUnavailable);
        // Once the pause is over it asks again, and takes the answer when Orbit is back
        clock.now += POLICY_RETRY_MS;
        get.mockResolvedValueOnce(answer({ policyRevision: 9 }));
        expect((await source.read('b', 's1')).policyRevision).toBe(9);
        get.mockRejectedValue(new Error('down'));
        clock.now += POLICY_FRESH_MS + 1;
        expect((await source.read('b', 's1')).policyRevision).toBe(9);
    });

    it('does not ask again at once when there was no earlier answer, and asks again after the pause or a forget', async () => {
        const clock = { now: 1_000 };
        const source = sourceAt(clock);
        get.mockRejectedValue(new Error('down'));
        await expect(source.read('b', 's1')).rejects.toBeInstanceOf(ToolPolicyUnavailable);
        await expect(source.read('b', 's1')).rejects.toBeInstanceOf(ToolPolicyUnavailable);
        expect(get).toHaveBeenCalledTimes(1);
        source.forget('b', 's1');
        await expect(source.read('b', 's1')).rejects.toBeInstanceOf(ToolPolicyUnavailable);
        expect(get).toHaveBeenCalledTimes(2);
        clock.now += POLICY_RETRY_MS;
        get.mockResolvedValueOnce(answer());
        await expect(source.read('b', 's1')).resolves.toMatchObject({ policyRevision: 4 });
    });

    it('can not be read at all with no earlier answer', async () => {
        get.mockRejectedValue(new Error('down'));
        await expect(sourceAt({ now: 1 }).read('b', 's1')).rejects.toBeInstanceOf(ToolPolicyUnavailable);
    });

    it('can not be read without an Orbit to ask', async () => {
        await expect(sourceAt({ now: 1 }, null).read('b', 's1')).rejects.toBeInstanceOf(ToolPolicyUnavailable);
        expect(get).not.toHaveBeenCalled();
    });

    it('does not keep an answer that is not a policy', async () => {
        get.mockResolvedValue({ data: { hello: 'world' } });
        await expect(sourceAt({ now: 1 }).read('b', 's1')).rejects.toBeInstanceOf(ToolPolicyUnavailable);
    });

    it('asks again at once after forget', async () => {
        get.mockResolvedValue(answer());
        const source = sourceAt({ now: 1 });
        await source.read('b', 's1');
        source.forget('b', 's1');
        await source.read('b', 's1');
        expect(get).toHaveBeenCalledTimes(2);
    });
});
