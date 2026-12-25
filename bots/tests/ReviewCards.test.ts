/**
 * The cards of a long review (mock "File handoff", pictures 1, 3, 4 and 6): made from Orbit's record only, shown under the Brick's words,
 * updated in place with Stop, and ending as a finished card with a notes file, or as not finished.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReplyReviews, asReviewRequest, reviewMoment, clearReviewStops, markReviewStopped, reviewStoppedBetween, reviewCardBody, reviewCardOf, reviewNewsOf, reviewNotesFile, reviewStopped, withReviewNews, type ReviewNews } from '../ai/ReviewCards';
import { KEEP_NOTE_TOOL, START_REVIEW_TOOL, runReviewTool, type ReviewToolContext } from '../ai/FileReviewTools';
import type { ReviewView } from '../ai/FileReviewTypes';
import { parseReviewCard } from '../../libs/shared-utils/src/ReviewCard';

const item = (name: string, over: Partial<ReviewView['items'][number]> = {}): ReviewView['items'][number] => ({ name, state: 'pending', reason: null, note: null, findings: 0, problems: [], ...over });

const view = (over: Partial<ReviewView> = {}): ReviewView => ({
    id: 'rev-1',
    title: 'Review review-pack.zip',
    file: { ref: 'f12', name: 'review-pack.zip', bytes: 2_400_000 },
    status: 'running',
    stopReason: null,
    found: 12,
    readHere: 10,
    reviewed: 0,
    notYet: ['docs/a.docx', 'b.pdf'],
    cantRead: [{ name: 'Salaries.xlsx', reason: 'locked' }],
    findings: 0,
    items: [item('docs/a.docx'), item('b.pdf')],
    ...over,
});

const finished = view({
    status: 'finished',
    reviewed: 10,
    notYet: [],
    findings: 2,
    items: [item('contracts/b.pdf', { state: 'reviewed', note: 'No date', findings: 1, problems: [{ text: 'no sign-off date', page: 4, tab: null, onComputer: false }] }), item('Prices.xlsx', { state: 'reviewed', findings: 1, problems: [{ text: 'tab Q3 is empty', page: null, tab: 3, onComputer: true }] })],
});

afterEach(() => clearReviewStops('b1', 'u1'));

describe('a card made from the record', () => {
    it('shows found, read here and reviewed apart, the file it is on, and what cannot be read', () => {
        const card = reviewCardOf(view(), 'progress', { computer: true });
        expect(card).toMatchObject({ found: 12, readHere: 10, reviewed: 0, now: 'a.docx', computer: true, file: { name: 'review-pack.zip', archive: true }, cantRead: [{ name: 'Salaries.xlsx', reason: 'locked' }] });
        expect(card.problems).toEqual([]);
        expect(parseReviewCard(JSON.parse(JSON.stringify(card)))).toEqual(card);
    });

    it('lists each problem with its page or tab on the finished card, keeps the path that opens it, and says how many more there are', () => {
        const card = reviewCardOf(finished, 'finished');
        expect(card.problems).toEqual([
            { file: 'b.pdf', path: 'contracts/b.pdf', text: 'no sign-off date', page: 4 },
            { file: 'Prices.xlsx', path: 'Prices.xlsx', text: 'tab Q3 is empty', tab: 3, onComputer: true },
        ]);
        expect(card.problemsMore).toBe(0);
        const twenty = (name: string) => item(name, { state: 'reviewed', findings: 20, problems: Array.from({ length: 20 }, (_, i) => ({ text: `p${i}`, page: null, tab: null, onComputer: false })) });
        const many = view({ status: 'finished', items: [twenty('a.pdf'), twenty('b.pdf')] });
        expect(reviewCardOf(many, 'finished')).toMatchObject({ problemsMore: 15 });
        expect(reviewCardBody(card)).toBe('✓ review-pack.zip · 10 / 12\n• b.pdf · no sign-off date · p. 4\n• Prices.xlsx · tab Q3 is empty · #3');
    });

    it('never shows a password that was in a note or a problem', () => {
        const leaked = view({ status: 'finished', items: [item('a.pdf', { state: 'reviewed', note: 'password: hunter2secret', findings: 1, problems: [{ text: 'password: hunter2secret is written on it', page: 1, tab: null, onComputer: false }] })] });
        expect(JSON.stringify(reviewCardOf(leaked, 'finished'))).not.toContain('hunter2secret');
        expect(reviewNotesFile(leaked)).not.toContain('hunter2secret');
    });

    it('writes the notes file from the record, file by file', () => {
        expect(reviewNotesFile(finished)).toBe(['# review-pack.zip', '', '✓ 10 / 12', '', '## contracts/b.pdf', '', 'No date', '', '- no sign-off date (p. 4)', '', '## Prices.xlsx', '', '- tab Q3 is empty (#3)', '', '## ✗ Salaries.xlsx', ''].join('\n'));
    });
});

describe('the cards of one reply', () => {
    const kinds = (updates: Array<{ card: { card: string; state: string; ask?: true; stopReason?: string } }>) => updates.map((u) => `${u.card.card}:${u.card.state}${u.card.ask ? ':ask' : ''}${u.card.stopReason ? `:${u.card.stopReason}` : ''}`);

    it('shows how far it is at once, then the finished card with the notes, which takes its place', () => {
        const reviews = new ReplyReviews();
        expect(kinds(reviews.heard({ kind: 'start', review: view() }))).toEqual(['progress:running']);
        expect(kinds(reviews.heard({ kind: 'note', review: view({ reviewed: 1 }) }))).toEqual(['progress:running']);
        reviews.heard({ kind: 'end', review: finished });
        const ended = reviews.end();
        expect(kinds(ended.updates)).toEqual(['progress:finished']);
        expect(kinds(ended.done?.cards ?? [])).toEqual(['finished:finished']);
        expect(ended.done?.notes).toEqual([expect.stringContaining('# review-pack.zip')]);
    });

    it('carrying on shows how far it already is', () => {
        const reviews = new ReplyReviews();
        expect(kinds(reviews.heard({ kind: 'start', resumed: true, review: view({ reviewed: 6 }) }))).toEqual(['progress:running']);
    });

    it('a reply that ends part-way leaves no card saying it is working, and offers to carry on only when no question card did', () => {
        const alone = new ReplyReviews();
        alone.heard({ kind: 'note', review: view({ reviewed: 6 }) });
        expect(kinds(alone.end().updates)).toEqual(['progress:stopped:ask:unfinished']);
        const failed = new ReplyReviews();
        failed.heard({ kind: 'note', review: view({ reviewed: 6 }) });
        expect(kinds(failed.end(true).updates)).toEqual(['progress:stopped:ask:connection']);
        const asked = new ReplyReviews();
        asked.heard({ kind: 'note', review: view({ reviewed: 6 }) });
        asked.heard({ kind: 'end', asked: true, review: view({ reviewed: 6, status: 'stopped', stopReason: 'allowance' }) });
        const ended = asked.end();
        expect(kinds(ended.updates)).toEqual(['progress:stopped:allowance']);
        expect(ended.done).toBeUndefined();
    });

    it('after a tap on Stop, a note still on its way does not set the card running again', () => {
        let tapped = false;
        const reviews = new ReplyReviews(() => tapped);
        reviews.heard({ kind: 'note', review: view({ reviewed: 1 }) });
        tapped = true;
        expect(reviews.heard({ kind: 'note', review: view({ reviewed: 2 }) })).toEqual([]);
        expect(kinds(reviews.end().updates)).toEqual(['progress:stopped:ask:you_stopped']);
    });

    it('the news rides on a tool result without the model seeing it', () => {
        const news: ReviewNews = { kind: 'note', review: view() };
        const result = withReviewNews({ ok: true }, [news]);
        expect(reviewNewsOf(result)).toEqual([news]);
        expect(JSON.stringify(result)).toBe('{"ok":true}');
        expect(reviewNewsOf(null)).toEqual([]);
    });
});

describe('the tools and the cards', () => {
    const call = { botId: 'b1', person: { signedIn: true, identifier: 'u1', name: 'Sara' }, chat: { kind: 'dm' as const, ref: '!dm:x' } };
    function context() {
        const heard: ReviewNews[] = [];
        const admin = {
            beginFileReview: vi.fn(async () => ({ ok: true as const, review: view(), resumed: false })),
            keepReviewItem: vi.fn(async () => ({ ok: true as const, review: view({ reviewed: 1 }) })),
            endFileReview: vi.fn(),
            readFileReview: vi.fn(),
        };
        const ctx = { admin: admin as never, call: call as never, hasComputer: async () => true, onReview: (news: ReviewNews) => void heard.push(news) } as ReviewToolContext;
        return { ctx, admin, heard };
    }

    it('tell the cards what Orbit answered at each step', async () => {
        const { ctx, heard } = context();
        await runReviewTool(START_REVIEW_TOOL, { file: 'f12', job: 'x', members: [{ name: 'a.docx' }] }, ctx);
        await runReviewTool(KEEP_NOTE_TOOL, { review: 'rev-1', name: 'a.docx', problems: [] }, ctx);
        expect(heard.map((news) => news.kind)).toEqual(['start', 'note']);
        expect(heard[0].computer).toBe(true);
    });

    it('keep a page only for a PDF and a tab only for a spreadsheet: a place is never guessed for another kind of file', async () => {
        const { ctx, admin } = context();
        const problems = [{ text: 'no date', page: 4, tab: 2 }, { text: '' }, { text: 'bad page', page: 0 }];
        const sent = async (name: string) => {
            await runReviewTool(KEEP_NOTE_TOOL, { review: 'rev-1', name, problems }, ctx);
            return (admin.keepReviewItem.mock.calls.at(-1) as unknown[])[3];
        };
        expect(await sent('a.pdf')).toMatchObject({ findings: 2, problems: [{ text: 'no date', page: 4 }, { text: 'bad page' }] });
        expect(await sent('a.xlsx')).toMatchObject({ problems: [{ text: 'no date', tab: 2 }, { text: 'bad page' }] });
        expect(await sent('a.docx')).toMatchObject({ problems: [{ text: 'no date' }, { text: 'bad page' }] });
    });

    it('cuts a long problem without splitting an emoji in two', async () => {
        const { ctx, admin } = context();
        await runReviewTool(KEEP_NOTE_TOOL, { review: 'rev-1', name: 'a.pdf', problems: [{ text: `${'x'.repeat(149)}😀 end` }] }, ctx);
        const sent = (admin.keepReviewItem.mock.calls.at(-1) as unknown[])[3] as { problems: Array<{ text: string }> };
        expect(sent.problems[0].text).toBe('x'.repeat(149));
    });

    it('after a tap on Stop read nothing more and do not begin that review again', async () => {
        const { ctx, admin } = context();
        markReviewStopped('b1', 'u1', ['rev-1', 'f12']);
        expect(await runReviewTool(KEEP_NOTE_TOOL, { review: 'rev-1', name: 'a.docx' }, ctx)).toMatchObject({ reviewed: false });
        expect(await runReviewTool(START_REVIEW_TOOL, { file: 'f12', job: 'x', members: [{ name: 'a.docx' }] }, ctx)).toHaveProperty('error');
        expect(admin.keepReviewItem).not.toHaveBeenCalled();
        expect(admin.beginFileReview).not.toHaveBeenCalled();
        clearReviewStops('b1', 'u1');
        expect(reviewStopped('b1', 'u1', 'f12')).toBe(false);
    });

    it('a Stop mark is let go after an hour', () => {
        markReviewStopped('b1', 'u1', ['rev-1'], undefined, 1_000);
        expect(reviewStopped('b1', 'u1', 'rev-1', 0, 1_000 + 59 * 60_000)).toBe(true);
        expect(reviewStopped('b1', 'u1', 'rev-1', 0, 1_000 + 61 * 60_000)).toBe(false);
    });
});

describe('what a card says is what happened', () => {
    it('sees a Stop between two requests whichever of them is named first', () => {
        const older = reviewMoment();
        markReviewStopped('b1', 'u1', ['rev-1']);
        const newer = reviewMoment();
        expect(reviewStoppedBetween('b1', 'u1', older, newer)).toBe(true);
        expect(reviewStoppedBetween('b1', 'u1', newer, older)).toBe(true);
        expect(reviewStoppedBetween('b1', 'u1', newer, reviewMoment())).toBe(false);
    });

    it('offers nothing to continue when no file was read and none is left', () => {
        const reviews = new ReplyReviews();
        reviews.heard({ kind: 'note', review: view({ reviewed: 0, notYet: [], cantRead: [{ name: 'a.pdf', reason: 'locked' }] }) });
        const [update] = reviews.end().updates;
        expect(update.card).toMatchObject({ state: 'stopped' });
        expect(update.card.ask).toBeUndefined();
    });

    it('a Stop holds for what came in before the tap, however it was started, and for nothing that came in after', async () => {
        const before = reviewMoment();
        markReviewStopped('b1', 'u1', ['rev-1']);
        const after = reviewMoment();
        expect(await asReviewRequest(before, async () => reviewStopped('b1', 'u1', 'rev-1'))).toBe(true);
        expect(await asReviewRequest(after, async () => reviewStopped('b1', 'u1', 'rev-1'))).toBe(false);
    });

    it('two notes answered out of order never take the count back', () => {
        const reviews = new ReplyReviews();
        reviews.heard({ kind: 'note', review: view({ reviewed: 3 }) });
        expect(reviews.heard({ kind: 'note', review: view({ reviewed: 2 }) })[0].card.reviewed).toBe(3);
        expect(reviews.end().updates.at(-1)?.card.reviewed).toBe(3);
    });

    it('still says how many problems there are when they were kept only as a count', () => {
        const item = { name: 'a.pdf', state: 'reviewed' as const, reason: null, note: 'x', findings: 3, problems: [] };
        const record = view({ status: 'finished', items: [item] });
        const card = reviewCardOf(record, 'finished');
        expect(card.problems).toEqual([]);
        expect([card.problemsMore, card.problemsCounted]).toEqual([0, 3]);
        expect(reviewCardBody(card)).toContain('… +3');
        expect(reviewNotesFile(record)).toContain('x\n\n- … +3');
    });

    it('gives each review finished in one reply its own notes file', () => {
        const reviews = new ReplyReviews();
        for (const id of ['rev-1', 'rev-2']) reviews.heard({ kind: 'end', review: view({ id, status: 'finished', notYet: [], file: { ref: id, name: `${id}.zip`, bytes: 1 } }) });
        expect(reviews.end().done?.notes).toEqual([expect.stringContaining('# rev-1.zip'), expect.stringContaining('# rev-2.zip')]);
    });

    it('a review Orbit holds as finished keeps its results when the last words fail', () => {
        const reviews = new ReplyReviews();
        reviews.heard({ kind: 'note', review: view({ reviewed: 1 }) });
        reviews.heard({ kind: 'end', review: view({ status: 'finished', notYet: [] }) });
        const ended = reviews.end(true);
        expect(ended.done?.cards.map((update) => update.card.card)).toEqual(['finished']);
        expect(ended.done?.notes).toBeDefined();
    });

    it('names the reviews with nothing left that were never ended', () => {
        const reviews = new ReplyReviews();
        reviews.heard({ kind: 'note', review: view({ reviewed: 2, notYet: [] }) });
        expect(reviews.allRead()).toEqual(['rev-1']);
        reviews.heard({ kind: 'end', review: view({ status: 'finished', reviewed: 2, notYet: [] }) });
        expect(reviews.allRead()).toEqual([]);
    });

    it('still closes one with nothing left when Stop was tapped after its last file, and never one that read no file', () => {
        const reviews = new ReplyReviews(() => true);
        reviews.heard({ kind: 'note', review: view({ reviewed: 2, notYet: [] }) });
        expect(reviews.allRead()).toEqual(['rev-1']);
        const none = new ReplyReviews();
        none.heard({ kind: 'start', review: view({ reviewed: 0, notYet: [], cantRead: [{ name: 'a.pdf', reason: 'locked' }] }) });
        expect(none.allRead()).toEqual([]);
    });

    it('an older Stop whose answer came late does not undo a newer one', () => {
        const first = reviewMoment();
        const carryOn = reviewMoment();
        const second = reviewMoment();
        markReviewStopped('b1', 'u1', ['rev-1'], second);
        markReviewStopped('b1', 'u1', ['rev-1'], first);
        expect(reviewStopped('b1', 'u1', 'rev-1', carryOn)).toBe(true);
    });
});

describe('a card fits one chat event', () => {
    it('lists fewer problems when long names in a three-byte script would pass the limit, and counts the rest as more', () => {
        const long = '檢'.repeat(150);
        const items = Array.from({ length: 25 }, (_, i) => item(`${'夾'.repeat(100)}/${i}${long}.pdf`, { state: 'reviewed', findings: 1, problems: [{ text: long, page: 4, tab: null, onComputer: true }] }));
        const card = reviewCardOf(view({ status: 'finished', reviewed: 25, found: 25, readHere: 25, notYet: [], findings: 25, items, cantRead: Array.from({ length: 8 }, () => ({ name: long, reason: 'locked' as const })) }), 'finished');
        const body = reviewCardBody(card);
        const asEdit = { msgtype: 'm.notice', body: `* ${body}`, 'm.new_content': { msgtype: 'm.notice', body, 'universe.review': card }, 'm.relates_to': { rel_type: 'm.replace', event_id: '$x'.repeat(22) } };
        expect(Buffer.byteLength(JSON.stringify(asEdit))).toBeLessThan(60_000);
        expect(card.problems.length).toBeGreaterThan(0);
        expect(card.problems.length + card.problemsMore).toBe(25);
        expect(parseReviewCard(JSON.parse(JSON.stringify(card)))).toEqual(card);
    });
});
