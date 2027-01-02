/**
 * A long file written in parts (#2346): it waits in a private draft until no part is left, and only then is saved once.
 */
import { describe, expect, it, vi } from 'vitest';
import { fillPart, MemoryDraftStore, newDraftTurn, partsOf, RedisDraftStore, SAVE_IF_CURRENT, unfinishedLine, withDraftLock, type ArtifactDraft } from '../ai/ArtifactDrafts';
import { formatArtifactResult, runArtifactTool, type ArtifactContext } from '../ai/ArtifactTools';

const SKELETON = '<style>/* [[PART: style]] */</style>\n<script>\n// [[PART: game]]\n</script>\n<!-- [[PART: help]] -->';
const summary = { id: 'art-1', title: 'Tap', kind: 'app' as const, makerName: 'Scout', version: 1 };

function setup(admin: Record<string, unknown> = {}, store = new MemoryDraftStore()) {
    const orbit = {
        makeArtifact: vi.fn(async () => ({ artifact: summary, version: { number: 1, summary: null }, hidden: false })),
        changeArtifact: vi.fn(async () => ({ artifact: summary, version: { number: 2, summary: null }, hidden: false })),
        readArtifact: vi.fn(async () => ({ artifact: summary, version: { number: 1, summary: null }, content: '<h1>Hi</h1>\n<p>old</p>', hidden: false })),
        listArtifactsInChat: vi.fn(async () => ({ artifacts: [], hidden: false })),
        ...admin,
    };
    const turn = newDraftTurn();
    const context = {
        admin: orbit as never,
        botId: 'bot1',
        person: { signedIn: true, identifier: 'uuid-1', name: 'Alice' },
        chat: { kind: 'dm' as const, ref: '!dm' },
        drafts: { store, scope: 'bot1|uuid-1|dm', turn },
    } satisfies ArtifactContext;
    return { orbit, turn, store, context };
}
const start = (context: ArtifactContext) => runArtifactTool('make_artifact', { title: 'Tap', kind: 'app', content: SKELETON }, context);
const write = (context: ArtifactContext, id: unknown, part: string, content: string) => runArtifactTool('change_artifact', { id, part, content }, context);

describe('parts in a file', () => {
    it('reads the names in order', () => {
        expect(partsOf(SKELETON)).toEqual(['style', 'game', 'help']);
        expect(partsOf('<h1>[[not one]]</h1>')).toEqual([]);
    });

    it('takes the comment around a marker with it, so a part is never left commented out', () => {
        expect(fillPart(SKELETON, 'style', 'body{}')).toContain('<style>body{}</style>');
        expect(fillPart(SKELETON, 'game', 'start()')).toContain('<script>\nstart()\n</script>');
        expect(fillPart(SKELETON, 'HELP', '<p>?</p>')).toContain('\n<p>?</p>');
        expect(fillPart(SKELETON, 'help', '<p>?</p>')).not.toContain('<!--');
    });

    it('reads a broken marker once, however long it runs', () => {
        const broken = '[[PART:'.repeat(20_000) + ' '.repeat(200_000) + '<!--' + ' '.repeat(200_000);
        const before = Date.now();
        expect(partsOf(broken)).toEqual([]);
        expect(fillPart(broken, 'a', 'x')).toBeUndefined();
        expect(Date.now() - before).toBeLessThan(2000);
    });

    it('keeps the limit on a name, and the spaces around it', () => {
        expect(partsOf(`[[PART:   ${'a'.repeat(60)}   ]] [[PART: ${'b'.repeat(61)}]] [[PART:   ]]`)).toEqual(['a'.repeat(60)]);
    });

    it('writes the text exactly, dollar signs and all, and leaves an address alone', () => {
        expect(fillPart('a [[PART: x]] b', 'x', "$& $1 $'")).toBe("a $& $1 $' b");
        expect(fillPart('https://[[PART: x]]', 'x', 'host')).toBe('https://host');
        expect(fillPart('a', 'x', 'y')).toBeUndefined();
    });
});

describe('a file written in parts', () => {
    it('saves nothing until the last part, then saves it once and shows its card', async () => {
        const { orbit, turn, context, store } = setup();
        const started = await start(context);
        expect(started.result).toMatchObject({ draft: true, done: 0, total: 3, parts: ['style', 'game', 'help'] });
        expect(started.card).toBeUndefined();
        const id = started.result.id as string;

        const first = await write(context, id, 'style', 'body{}');
        expect(first.result).toMatchObject({ draft: true, written: 'style', done: 1, total: 3 });
        expect(formatArtifactResult('change_artifact', first.result)).toContain('Now write part "game"');
        await write(context, id, 'game', 'start()');
        expect(orbit.makeArtifact).not.toHaveBeenCalled();
        expect([...turn.open.values()]).toMatchObject([{ id, done: 2, total: 3 }]);

        const last = await write(context, id, 'help', '<p>?</p>');
        expect(orbit.makeArtifact).toHaveBeenCalledTimes(1);
        expect((orbit.makeArtifact.mock.calls[0] as unknown[])[1]).toMatchObject({ title: 'Tap', kind: 'app', content: '<style>body{}</style>\n<script>\nstart()\n</script>\n<p>?</p>' });
        expect(last.card).toMatchObject({ id: 'art-1', version: 1 });
        expect(last.result).toMatchObject({ success: true, finishedDraft: id });
        expect(turn.open.size).toBe(0);
        expect(await store.list('bot1|uuid-1|dm')).toEqual([]);
    });

    it('sends the card line and the preview script with the file when it is saved at last', async () => {
        const { orbit, context } = setup();
        const id = (await runArtifactTool('make_artifact', { title: 'Tap', kind: 'app', content: SKELETON, line: 'Tap the dots' }, context)).result.id as string;
        await write(context, id, 'style', 'a');
        await write(context, id, 'game', 'b');
        await runArtifactTool('change_artifact', { id, part: 'help', content: 'c', play: [{ t: 100, key: 'Space' }] }, context);
        expect((orbit.makeArtifact.mock.calls[0] as unknown[])[1]).toMatchObject({ line: 'Tap the dots', play: [{ t: 100, key: 'Space' }] });
    });

    it('is found again in a later reply, for "Finish it"', async () => {
        const first = setup();
        const id = (await start(first.context)).result.id as string;
        await write(first.context, id, 'style', 'a');
        const later = setup({}, first.store);
        const next = await write(later.context, id, 'game', 'b');
        expect(next.result).toMatchObject({ done: 2, total: 3 });
    });

    it('counts a part split into smaller ones as not written yet', async () => {
        const { context } = setup();
        const id = (await start(context)).result.id as string;
        const split = await write(context, id, 'game', '// [[PART: moves]]\n// [[PART: score]]');
        expect(split.result).toMatchObject({ done: 0, total: 4, parts: ['style', 'moves', 'score', 'help'] });
    });

    it('stops after two writes in a row that save nothing, and keeps what was written', async () => {
        const { context, turn } = setup();
        const id = (await start(context)).result.id as string;
        await write(context, id, 'style', 'a');
        const once = await write(context, id, 'nope', 'b');
        expect(once.result.error).toContain('There is no part named "nope"');
        const twice = await write(context, id, 'nope', 'b');
        expect(twice.result.error).toContain('Stop writing this file now');
        expect((await write(context, id, 'game', 'c')).result.error).toContain('No more of this file');
        expect(turn.open.get(id)).toMatchObject({ done: 1, total: 3 });
    });

    it('never lets an edit take a part out', async () => {
        const { context } = setup();
        const id = (await start(context)).result.id as string;
        const run = await runArtifactTool('change_artifact', { id, edits: [{ old: '<!-- [[PART: help]] -->', new: '' }] }, context);
        expect(run.result.error).toContain("can't take a part out");
    });

    it('leaves the version people have as it is while a change is written in parts', async () => {
        const { orbit, context } = setup();
        const started = await runArtifactTool('change_artifact', { id: 'art-1', edits: [{ old: '<p>old</p>', new: '<p>[[PART: new]]</p>' }] }, context);
        expect(started.result).toMatchObject({ draft: true, total: 1 });
        expect(orbit.changeArtifact).not.toHaveBeenCalled();
        await write(context, started.result.id, 'new', 'fresh');
        expect((orbit.changeArtifact.mock.calls[0] as unknown[])[0]).toBe('art-1');
        expect((orbit.changeArtifact.mock.calls[0] as unknown[])[2]).toMatchObject({ content: '<h1>Hi</h1>\n<p>fresh</p>', baseVersion: 1 });
    });

    it('keeps the draft when Orbit does not take the save, and saves it on the next call', async () => {
        const makeArtifact = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ artifact: summary, version: { number: 1 }, hidden: false });
        const { context } = setup({ makeArtifact });
        const id = (await runArtifactTool('make_artifact', { title: 'Tap', kind: 'app', content: '[[PART: a]]' }, context)).result.id as string;
        expect((await write(context, id, 'a', 'x')).result.error).toBeTruthy();
        const again = await runArtifactTool('change_artifact', { id }, context);
        expect(again.card).toBeTruthy();
        expect(makeArtifact.mock.calls[1][1]).toMatchObject({ content: 'x' });
    });

    /** A draft with every part written whose first save failed with `failure`. */
    async function unsaved(admin: Record<string, unknown>) {
        const t = setup(admin);
        const id = (await runArtifactTool('make_artifact', { title: 'Tap', kind: 'app', content: '[[PART: a]]' }, t.context)).result.id as string;
        expect((await write(t.context, id, 'a', 'x')).result.error).toBeTruthy();
        return { ...t, id };
    }
    const lostThenOk = () => vi.fn().mockRejectedValueOnce(new Error('no answer')).mockResolvedValue({ artifact: summary, version: { number: 1 }, hidden: false });
    const holds = (content: string) => vi.fn(async () => ({ artifact: summary, version: { number: 1, summary: null }, content, hidden: false }));

    it('never saves twice when the save landed and only its answer was lost', async () => {
        const listed = vi.fn().mockResolvedValueOnce({ artifacts: [], hidden: false }).mockResolvedValue({ artifacts: [summary], hidden: false });
        const { context, orbit, id, store } = await unsaved({ makeArtifact: lostThenOk(), readArtifact: holds('x'), listArtifactsInChat: listed });
        const again = await runArtifactTool('change_artifact', { id }, context);
        expect(again.card).toMatchObject({ id: 'art-1', version: 1 });
        expect(again.result).toMatchObject({ success: true, finishedDraft: id });
        expect(orbit.makeArtifact).toHaveBeenCalledTimes(1);
        expect(await store.list('bot1|uuid-1|dm')).toEqual([]);
    });

    it('finds the lost save under the title it was sent with, though the file was renamed since', async () => {
        const listed = vi.fn().mockResolvedValueOnce({ artifacts: [], hidden: false }).mockResolvedValue({ artifacts: [summary], hidden: false });
        const { context, orbit, id } = await unsaved({ makeArtifact: lostThenOk(), readArtifact: holds('x'), listArtifactsInChat: listed });
        const again = await runArtifactTool('change_artifact', { id, title: 'Tap two' }, context);
        expect(again.result).toMatchObject({ success: true, finishedDraft: id, title: 'Tap' });
        expect(again.result.note).toContain('to rename it "Tap two"');
        expect(orbit.makeArtifact).toHaveBeenCalledTimes(1);
    });

    it('says what was sent since the lost save is not on it', async () => {
        const listed = vi.fn().mockResolvedValueOnce({ artifacts: [], hidden: false }).mockResolvedValue({ artifacts: [summary], hidden: false });
        const { context, id } = await unsaved({ makeArtifact: lostThenOk(), readArtifact: holds('x'), listArtifactsInChat: listed });
        const again = await runArtifactTool('change_artifact', { id, summary: 'Now with sound' }, context);
        expect(again.result.note).toContain('without the new summary');
    });

    it('keeps a title and summary sent with a part', async () => {
        const { context, orbit } = setup();
        const id = (await runArtifactTool('make_artifact', { title: 'Tap', kind: 'app', content: '[[PART: a]]' }, context)).result.id as string;
        await runArtifactTool('change_artifact', { id, part: 'a', content: 'x', title: 'Tap two', summary: 'Now with sound' }, context);
        expect((orbit.makeArtifact.mock.calls[0] as unknown[])[1]).toMatchObject({ title: 'Tap two', summary: 'Now with sound' });
    });

    it('saves nothing again while Orbit cannot say whether the last save landed', async () => {
        const listed = vi.fn().mockResolvedValueOnce({ artifacts: [], hidden: false }).mockRejectedValue(new Error('down'));
        const { context, orbit, id, store } = await unsaved({ makeArtifact: lostThenOk(), listArtifactsInChat: listed });
        const again = await runArtifactTool('change_artifact', { id }, context);
        expect(again.card).toBeUndefined();
        expect(orbit.makeArtifact).toHaveBeenCalledTimes(1);
        expect(await store.list('bot1|uuid-1|dm')).toHaveLength(1);
    });

    it('never takes an older artifact with the very same text for the save that was lost', async () => {
        const older = vi.fn(async () => ({ artifacts: [summary], hidden: false }));
        const { context, orbit, id } = await unsaved({ makeArtifact: lostThenOk(), readArtifact: holds('x'), listArtifactsInChat: older });
        const again = await runArtifactTool('change_artifact', { id }, context);
        expect(again.card).toBeTruthy();
        expect(orbit.makeArtifact).toHaveBeenCalledTimes(2);
    });

    it('sends nothing when it cannot first see what the chat already has', async () => {
        const { context, orbit } = setup({ listArtifactsInChat: vi.fn().mockRejectedValue(new Error('down')) });
        const id = (await runArtifactTool('make_artifact', { title: 'Tap', kind: 'app', content: '[[PART: a]]' }, context)).result.id as string;
        expect((await write(context, id, 'a', 'x')).result.error).toBeTruthy();
        expect(orbit.makeArtifact).not.toHaveBeenCalled();
    });

    it('never takes a change for saved while the artifact is still on the version it was made on', async () => {
        const changeArtifact = vi.fn().mockRejectedValueOnce(new Error('no answer')).mockResolvedValue({ artifact: summary, version: { number: 2 }, hidden: false });
        // Only the preview changes, so the text people have already reads as what was sent
        const { context, orbit } = setup({ changeArtifact, readArtifact: holds('<p>old</p>') });
        const id = (await runArtifactTool('change_artifact', { id: 'art-1', edits: [{ old: '<p>old</p>', new: '[[PART: a]]' }] }, context)).result.id as string;
        await write(context, id, 'a', '<p>old</p>');
        const again = await runArtifactTool('change_artifact', { id }, context);
        expect(again.result).toMatchObject({ success: true, version: 2 });
        expect(orbit.changeArtifact).toHaveBeenCalledTimes(2);
    });

    it('tells the model what a save found to have landed did not hold', () => {
        const line = formatArtifactResult('change_artifact', { success: true, id: 'art-1', title: 'Tap', version: 2, note: 'It was already saved, without what you just sent.' });
        expect(line).toContain('already saved, without what you just sent');
    });

    it('takes out the media a change in parts names, when the file is saved', async () => {
        const { context, orbit } = setup();
        const id = (await runArtifactTool('change_artifact', { id: 'art-1', content: '[[PART: a]]\n[[PART: b]]', dropMedia: ['song.mp3'] }, context)).result.id as string;
        await runArtifactTool('change_artifact', { id, part: 'a', content: 'one', dropMedia: ['cat.png'] }, context);
        await write(context, id, 'b', 'two');
        expect((orbit.changeArtifact.mock.calls[0] as unknown[])[2]).toMatchObject({ dropMedia: ['song.mp3', 'cat.png'] });
    });

    it('takes a smaller file, or an edit, for a draft Orbit turned down with every part written', async () => {
        const { context, orbit, id } = await unsaved({ makeArtifact: lostThenOk() });
        const again = await runArtifactTool('change_artifact', { id, content: 'small' }, context);
        expect(again.card).toBeTruthy();
        expect((orbit.makeArtifact.mock.calls[1] as unknown[])[1]).toMatchObject({ content: 'small' });
    });

    it('never takes the text sent for a part as the whole file', async () => {
        const { context, orbit, id } = await unsaved({ makeArtifact: lostThenOk() });
        await write(context, id, 'a', 'only a piece');
        expect((orbit.makeArtifact.mock.calls[1] as unknown[])[1]).toMatchObject({ content: 'x' });
    });

    it('tells a change the artifact moved on under it, and saves it on the newer version', async () => {
        const readArtifact = vi.fn(async () => ({ artifact: summary, version: { number: 1, summary: null }, content: '<p>old</p>', hidden: false }));
        const changeArtifact = vi.fn().mockRejectedValueOnce(new Error('stale')).mockResolvedValue({ artifact: summary, version: { number: 4 }, hidden: false });
        const { context } = setup({ readArtifact, changeArtifact });
        const id = (await runArtifactTool('change_artifact', { id: 'art-1', content: '[[PART: new]]' }, context)).result.id as string;
        readArtifact.mockResolvedValue({ artifact: summary, version: { number: 3, summary: null }, content: '<p>theirs</p>', hidden: false });
        const refused = await write(context, id, 'new', 'mine');
        expect(refused.result.error).toContain('on version 3 now');
        const saved = await runArtifactTool('change_artifact', { id, content: 'theirs and mine', baseVersion: 3 }, context);
        expect(saved.card).toBeTruthy();
        expect(changeArtifact.mock.calls[1][2]).toMatchObject({ content: 'theirs and mine', baseVersion: 3 });
    });

    it('starts no draft on a change written from an older version than the one people have', async () => {
        const readArtifact = vi.fn(async () => ({ artifact: summary, version: { number: 2, summary: null }, content: '<p>theirs</p>', hidden: false }));
        const { context, orbit, store } = setup({ readArtifact });
        const stale = await runArtifactTool('change_artifact', { id: 'art-1', content: '<p>old</p>[[PART: new]]', baseVersion: 1 }, context);
        expect(stale.result.error).toContain('on version 2 now');
        expect(await store.list('bot1|uuid-1|dm')).toEqual([]);
        expect(orbit.changeArtifact).not.toHaveBeenCalled();
        const fresh = await runArtifactTool('change_artifact', { id: 'art-1', content: '<p>theirs</p>[[PART: new]]', baseVersion: 2 }, context);
        expect(fresh.result).toMatchObject({ draft: true, total: 1 });
    });

    it('never moves a finished draft to a newer version without the whole file', async () => {
        const readArtifact = vi.fn(async () => ({ artifact: summary, version: { number: 1, summary: null }, content: '<p>old</p>', hidden: false }));
        const changeArtifact = vi.fn().mockRejectedValueOnce(new Error('stale')).mockResolvedValue({ artifact: summary, version: { number: 4 }, hidden: false });
        const { context } = setup({ readArtifact, changeArtifact });
        const id = (await runArtifactTool('change_artifact', { id: 'art-1', content: '[[PART: new]]' }, context)).result.id as string;
        readArtifact.mockResolvedValue({ artifact: summary, version: { number: 3, summary: null }, content: '<p>theirs</p>', hidden: false });
        await write(context, id, 'new', 'mine');
        await runArtifactTool('change_artifact', { id, baseVersion: 3 }, context);
        expect(changeArtifact.mock.calls[1][2]).toMatchObject({ content: 'mine', baseVersion: 1 });
    });

    it('is not named to a reply other people read, unless it was started in front of them', async () => {
        const { context } = setup();
        const id = (await start(context)).result.id as string;
        const run = await write({ ...context, everyoneHere: true }, id, 'style', 'a');
        expect(run.result.error).toContain("isn't here");
    });
});

describe('who a draft is named to', () => {
    it('is named again only where everyone now there was there when it was started', async () => {
        const { context } = setup();
        const together = (...present: string[]) => ({ ...context, everyoneHere: true, present });
        const id = (await start(together('uuid-bob', 'uuid-carol'))).result.id as string;
        expect((await write(together('uuid-bob'), id, 'style', 'a')).result).toMatchObject({ done: 1 });
        for (const present of [['uuid-dan'], ['uuid-bob', 'uuid-dan'], ['?']]) {
            expect((await write(together(...present), id, 'game', 'b')).result.error).toContain("isn't here");
        }
        // Alone again, it is theirs as before
        expect((await write(context, id, 'game', 'b')).result).toMatchObject({ done: 2 });
    });

    it('keeps nothing unfinished for someone there is no lasting way to know, and never saves a skeleton as the file', async () => {
        const { orbit, store, context } = setup();
        const { drafts: _none, ...without } = context;
        const run = await start({ ...without, noDrafts: true } as ArtifactContext);
        expect(run.result.error).toContain('Write the whole file in one call');
        expect(orbit.makeArtifact).not.toHaveBeenCalled();
        expect(await store.list('bot1|uuid-1|dm')).toEqual([]);
    });
});

describe('where drafts are kept', () => {
    const draft = (id: string, updatedAt: number): ArtifactDraft => ({ id, title: id, kind: 'app', content: '[[PART: a]]', summary: null, media: [], mediaNames: [], done: 0, updatedAt });

    it('keeps the newest three and lets a day-old one go', async () => {
        let now = 1_000_000_000;
        const store = new MemoryDraftStore(10, () => now);
        for (let i = 1; i <= 4; i++) await store.save('s', draft(`d${i}`, now + i));
        expect((await store.list('s')).map((one) => one.id)).toEqual(['d4', 'd3', 'd2']);
        now += 25 * 60 * 60 * 1000;
        expect(await store.list('s')).toEqual([]);
    });

    /** The shared store as two servers see it; `afterRead` runs once, between one server's read and its next step. */
    function sharedStore(entries: ArtifactDraft[] = []) {
        const hash = new Map(entries.map((one) => [one.id, JSON.stringify(one)]));
        const shared = {
            hash,
            afterRead: undefined as (() => Promise<unknown>) | undefined,
            redis: {
                hGetAll: vi.fn(async () => {
                    const read = Object.fromEntries(hash);
                    const then = shared.afterRead;
                    shared.afterRead = undefined;
                    await then?.();
                    return read;
                }),
                hSet: vi.fn(async (_key: string, field: string, value: string) => void hash.set(field, value)),
                hDel: vi.fn(async (_key: string, fields: string | string[]) => void [fields].flat().forEach((field) => hash.delete(field))),
                expire: vi.fn(async () => undefined),
                eval: vi.fn(async (script: string, options: { keys: string[]; arguments: string[] }) => fakeEval(hash, script, options.arguments)),
            },
        };
        return shared;
    }

    /** The two scripts the store runs, over one hash. */
    function fakeEval(hash: Map<string, string>, script: string, args: string[]): number {
        if (script === SAVE_IF_CURRENT) {
            const [id, value, , expected, ...own] = args;
            const held = hash.get(id);
            const stored = held === undefined ? undefined : JSON.parse(held);
            if (stored === undefined ? expected !== '' : !(expected !== '' && String(stored.rev ?? 0) === expected) && !own.includes(stored.wrote)) return 0;
            hash.set(id, value);
            return 1;
        }
        for (let i = 0; i < args.length; i += 2) if (hash.get(args[i]) === args[i + 1]) hash.delete(args[i]);
        return 0;
    }
    const hoursAgo = (hours: number) => Date.now() - hours * 60 * 60 * 1000;

    it('lets a day-old draft go from the shared store even while a newer one keeps the key alive', async () => {
        const { hash, redis } = sharedStore([draft('old', hoursAgo(25)), draft('new', hoursAgo(1))]);
        expect((await new RedisDraftStore(() => redis).list('s')).map((one) => one.id)).toEqual(['new']);
        expect([...hash.keys()]).toEqual(['new']);
    });

    it('never drops an expired draft that another server has written since it was read', async () => {
        const shared = sharedStore([draft('a', hoursAgo(25)), draft('b', hoursAgo(1))]);
        // The other server's own read drops the expired one first, then writes it anew
        shared.afterRead = () => new RedisDraftStore(() => shared.redis).save('s', draft('a', Date.now()));
        await new RedisDraftStore(() => shared.redis).list('s');
        expect([...shared.hash.keys()].sort()).toEqual(['a', 'b']);
    });

    it('never pushes out an oldest draft that another server has written since it was read', async () => {
        const shared = sharedStore([draft('a', hoursAgo(3)), draft('b', hoursAgo(2)), draft('c', hoursAgo(1))]);
        shared.afterRead = () => new RedisDraftStore(() => shared.redis).save('s', { ...draft('a', Date.now()), rev: 0 });
        await new RedisDraftStore(() => shared.redis).save('s', draft('d', Date.now()));
        expect([...shared.hash.keys()]).toContain('a');
        expect([...shared.hash.keys()]).toContain('d');
    });

    it('uses the shared store, and this process while it is away', async () => {
        const hash = new Map<string, string>();
        const redis = sharedStore().redis;
        redis.hGetAll.mockImplementation(async () => Object.fromEntries(hash));
        redis.eval.mockImplementation(async (script: string, options: { arguments: string[] }) => fakeEval(hash, script, options.arguments));
        await new RedisDraftStore(() => redis).save('s', draft('kept', Date.now()));
        // Another server, or this one after a restart
        expect((await new RedisDraftStore(() => redis).list('s')).map((one) => one.id)).toEqual(['kept']);
        const alone = new RedisDraftStore(() => null);
        await alone.save('s', draft('here', Date.now()));
        expect((await alone.list('s')).map((one) => one.id)).toEqual(['here']);
    });

    it('never brings back a draft removed while the shared store was away', async () => {
        const { hash, redis } = sharedStore([draft('done', hoursAgo(1))]);
        let away = true;
        const store = new RedisDraftStore(() => (away ? null : redis));
        await store.remove('s', 'done');
        away = false;
        expect(await store.list('s')).toEqual([]);
        expect(hash.size).toBe(0);
    });

    it('keeps the newer part when its own unanswered write had landed', async () => {
        const shared = sharedStore();
        const store = new RedisDraftStore(() => shared.redis);
        // The shared store takes the skeleton and the answer is lost
        shared.redis.eval.mockImplementationOnce(async (script: string, options: { arguments: string[] }) => {
            fakeEval(shared.hash, script, options.arguments);
            throw new Error('no answer');
        });
        const skeleton = draft('a', Date.now());
        await store.save('s', skeleton);
        skeleton.done = 1;
        await store.save('s', skeleton);
        expect(JSON.parse(shared.hash.get('a')!).done).toBe(1);
        expect((await store.list('s')).map((one) => one.done)).toEqual([1]);
    });

    it('removes it on its own later, with nobody asking about that person again', async () => {
        vi.useFakeTimers();
        try {
            const shared = sharedStore([draft('done', hoursAgo(1))]);
            shared.redis.hDel.mockRejectedValueOnce(new Error('down'));
            await new RedisDraftStore(() => shared.redis).remove('s', 'done');
            expect(shared.hash.size).toBe(1);
            await vi.advanceTimersByTimeAsync(31_000);
            expect(shared.hash.size).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('removes it later when the shared store refused the removal', async () => {
        const shared = sharedStore([draft('done', hoursAgo(1))]);
        shared.redis.hDel.mockRejectedValueOnce(new Error('down'));
        const store = new RedisDraftStore(() => shared.redis);
        await store.remove('s', 'done');
        expect(shared.hash.size).toBe(1);
        expect(await store.list('s')).toEqual([]);
        expect(shared.hash.size).toBe(0);
    });

    it('refuses a write made on a draft another server has written since', async () => {
        const shared = sharedStore([draft('a', Date.now())]);
        const one = new RedisDraftStore(() => shared.redis);
        const two = new RedisDraftStore(() => shared.redis);
        const [first] = await one.list('s');
        const [second] = await two.list('s');
        expect(await one.save('s', { ...first, content: 'one' })).toBe(true);
        expect(await two.save('s', { ...second, content: 'two' })).toBe(false);
        expect((await two.list('s'))[0].content).toBe('one');
    });

    it('gives the shared store what was written while it was away, once it answers', async () => {
        const shared = sharedStore([draft('a', hoursAgo(1))]);
        let away = false;
        const store = new RedisDraftStore(() => (away ? null : shared.redis));
        const [read] = await store.list('s');
        away = true;
        await store.save('s', { ...read, content: 'written while away', updatedAt: Date.now() });
        await store.save('s', { ...draft('new', Date.now()) });
        away = false;
        await store.list('s');
        const other = await new RedisDraftStore(() => shared.redis).list('s');
        expect(other.map((one) => one.id).sort()).toEqual(['a', 'new']);
        expect(other.find((one) => one.id === 'a')?.content).toBe('written while away');
    });

    it('never lets what was written while away cover a newer write by another server', async () => {
        const shared = sharedStore([draft('a', hoursAgo(1))]);
        let away = false;
        const store = new RedisDraftStore(() => (away ? null : shared.redis));
        const [read] = await store.list('s');
        away = true;
        await store.save('s', { ...read, content: 'written while away', updatedAt: Date.now() });
        const other = new RedisDraftStore(() => shared.redis);
        await other.save('s', { ...(await other.list('s'))[0], content: 'newer elsewhere', updatedAt: Date.now() });
        away = false;
        expect((await store.list('s'))[0].content).toBe('newer elsewhere');
    });

    it('runs one step of a scope at a time', async () => {
        const order: string[] = [];
        await Promise.all([
            withDraftLock('s', async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
                order.push('first');
            }),
            withDraftLock('s', async () => void order.push('second')),
        ]);
        expect(order).toEqual(['first', 'second']);
    });

    it('words the line for a file left unfinished', () => {
        expect(unfinishedLine({ title: 'Tap', done: 2 }, false)).toBe("I couldn't finish Tap. The 2 parts I finished are kept.");
        expect(unfinishedLine({ title: 'Tap', done: 1 }, false)).toContain('The part I finished is kept.');
        expect(unfinishedLine({ title: 'Tap', done: 0 }, false)).toBe("I couldn't finish Tap.");
        expect(unfinishedLine({ title: 'Tap', done: 2 }, true)).toBe('لم أتمكن من إكمال Tap. ما أنجزته محفوظ.');
    });
});
