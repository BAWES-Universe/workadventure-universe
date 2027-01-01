/**
 * The handover note (universe-ux #145): written for the owner only, in the Brick's own words, never with a key, a password or a
 * copied chat line, and counted like a reply they asked for.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { HandoverWriter, WRITE_HANDOVER_TOOL, readHandover, type HandoverDeps } from '../server/BrickHandover';
import type { NightLine } from '../server/BrickNight';

const chat: NightLine[] = [
    { sender: 'person', message: 'my supplier only answers on Tuesdays so call them then', at: 1 },
    { sender: 'bot', message: 'Noted.', at: 2 },
];
const written = { did: ['Wrote your weekly stock list.'], learned: ['Stock lists work best sorted by shelf.'], open: ['The spring list is half done.'], goodbye: 'Thank you for the good mornings.' };

function setUp(over: { items?: unknown; lines?: NightLine[] | null; allowed?: boolean; args?: Record<string, unknown>; orbitKeepsNotes?: boolean } = {}) {
    const runBrickTask = vi.fn(async (opts: Parameters<HandoverDeps['ai']['runBrickTask']>[0]) => {
        await opts.runTool(WRITE_HANDOVER_TOOL, over.args ?? written);
        return { ended: 'final' as const };
    });
    const replyAllowed = vi.fn(async () => over.allowed ?? true);
    const listBrickItems = vi.fn(async () => (over.items ?? { ok: true, items: [{ words: 'Sort the orders', kind: 'goal', state: 'on' }] }) as never);
    let now = 0;
    const heard = [...chat];
    const writer = new HandoverWriter({
        ai: { runBrickTask, replyAllowed },
        brick: async () => ({ name: 'Juno', instructions: '', providerId: 'p1', deleted: false }),
        ownChat: async () => (over.lines === undefined ? [...heard] : over.lines),
        admin: { listBrickItems, sharedFactsFor: async () => (over.orbitKeepsNotes === false ? null : { facts: [], declined: [] }) },
        now: () => now,
    });
    return { writer, runBrickTask, replyAllowed, listBrickItems, heard, later: (ms: number) => (now += ms) };
}

describe('the draft a Brick writes before it goes', () => {
    it('is written from its goals and the chat, counted as a reply they asked for, and paid once for a second look', async () => {
        const { writer, runBrickTask, replyAllowed, later } = setUp();
        expect(await writer.draft('brick-1', 'lina-uuid')).toEqual(written);
        const asked = runBrickTask.mock.calls[0][0];
        expect(asked.user).toContain('Sort the orders');
        expect(asked.user).toContain('supplier only answers on Tuesdays');
        expect(asked.usage).toMatchObject({ channel: 'dm', userId: 'lina-uuid' });
        expect(replyAllowed).toHaveBeenCalledWith('brick-1', 'p1', 'lina-uuid');
        expect(await writer.draft('brick-1', 'lina-uuid')).toEqual(written);
        expect(runBrickTask).toHaveBeenCalledTimes(1);
        later(11 * 60 * 1000);
        await writer.draft('brick-1', 'lina-uuid');
        expect(runBrickTask).toHaveBeenCalledTimes(2);
    });

    it('is for the owner only, asked every time', async () => {
        const { writer, runBrickTask, listBrickItems } = setUp();
        await writer.draft('brick-1', 'lina-uuid');
        listBrickItems.mockResolvedValue({ ok: false, status: 404, error: 'Brick not found' } as never);
        expect(await writer.draft('brick-1', 'lina-uuid')).toBe('not_theirs');
        expect(await setUp({ items: { ok: false, status: 404, error: 'x' } }).writer.draft('brick-1', 'omar-uuid')).toBe('not_theirs');
        expect(runBrickTask).toHaveBeenCalledTimes(1);
    });

    it('asks no model at a reply limit, with nothing to hand over, or when the chat cannot be read', async () => {
        const limited = setUp({ allowed: false });
        expect(await limited.writer.draft('b', 'u')).toBe('limit');
        const empty = setUp({ items: { ok: true, items: [] }, lines: [] });
        expect(await empty.writer.draft('b', 'u')).toEqual({ did: [], learned: [], open: [], goodbye: null });
        const unread = setUp({ lines: null });
        expect(await unread.writer.draft('b', 'u')).toBe('failed');
        for (const one of [limited, empty, unread]) expect(one.runBrickTask).not.toHaveBeenCalled();
    });

    it('writes afresh once a line it was written from is gone', async () => {
        const { writer, runBrickTask, heard } = setUp();
        await writer.draft('brick-1', 'lina-uuid');
        heard.splice(0, 1);
        await writer.draft('brick-1', 'lina-uuid');
        expect(runBrickTask).toHaveBeenCalledTimes(2);
        expect(runBrickTask.mock.calls[1][0].user).not.toContain('supplier only answers on Tuesdays');
    });

    it('spends no reply on an Orbit that could not keep the note', async () => {
        const { writer, runBrickTask, replyAllowed } = setUp({ orbitKeepsNotes: false });
        expect(await writer.draft('brick-1', 'lina-uuid')).toBe('not_theirs');
        expect(replyAllowed).not.toHaveBeenCalled();
        expect(runBrickTask).not.toHaveBeenCalled();
    });

    it('drops a line with a key or a password, and a line copied from the chat', () => {
        const key = ['sk', 'proj', 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0'].join('-');
        const read = readHandover({ did: [`Kept the key ${key}`, 'Sorted orders.'], learned: ['My supplier only answers on Tuesdays so call them then', 'Call the supplier on Tuesdays.'], open: 'nothing', goodbye: `bye ${key}` }, chat);
        expect(read).toEqual({ did: ['Sorted orders.'], learned: ['Call the supplier on Tuesdays.'], open: [], goodbye: null });
    });
});
