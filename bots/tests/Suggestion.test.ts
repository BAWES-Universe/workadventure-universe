/**
 * A suggestion is read before it goes (approved item 39): the Brick drafts it, nothing is sent, and the sender hears once, in the
 * suggestion's own language, when it is live.
 */
import { describe, expect, it, vi } from 'vitest';
import { newReportTurn, reportToolDefinition, runReportTool, type ReportToolContext } from '../ai/ReportTools';
import type { BrickNote } from '../ai/BrickTools';
import { BRICK_HELPED_KEY, deliverReports, saidNotices, suggestionLiveText } from '../server/ReportDelivery';

const drafted = { token: 'sealed-token-0123456789', title: 'Sort files by date', change: 'Files get a “Newest first” order.', words: 'I wish I could sort my files by date.' };

function context(over: Partial<ReportToolContext['admin']> = {}) {
    const admin = { sendBrickReport: vi.fn(), draftSuggestion: vi.fn().mockResolvedValue(drafted), ...over };
    const notes: BrickNote[] = [];
    const ctx: ReportToolContext = { admin, botId: 'brick-1', personKey: 'person:u1', turn: newReportTurn('$e1'), notes, theirWords: drafted.words };
    return { admin, notes, ctx };
}
const args = { kind: 'idea', area: 'files', effect: 'idea', suggestion: { title: drafted.title, change: drafted.change } };

describe('a suggestion', () => {
    it('is offered to the model as something the person sends', () => {
        const tool = reportToolDefinition().function;
        expect(tool.description).toContain('NOT sent');
        expect((tool.parameters as { properties: Record<string, unknown> }).properties.suggestion).toBeDefined();
    });

    it('sends nothing: it is drafted, shown with their exact words kept aside, and the Brick is told it was not sent', async () => {
        const { admin, notes, ctx } = context();
        const [first, second] = await Promise.all([runReportTool(args, ctx), runReportTool(args, ctx)]);
        expect(admin.sendBrickReport).not.toHaveBeenCalled();
        expect(admin.draftSuggestion).toHaveBeenCalledTimes(1);
        expect(admin.draftSuggestion).toHaveBeenCalledWith(expect.objectContaining({ botId: 'brick-1', personKey: 'person:u1', area: 'files', words: drafted.words }));
        expect(first).toMatchObject({ sent: false, shown: true });
        expect(second).toMatchObject({ sent: false, shown: true });
        expect(notes).toEqual([expect.objectContaining({ kind: 'suggestion', ...drafted })]);
    });

    it('says it could not be shown when Orbit cannot draft it, and still sends nothing', async () => {
        const { admin, notes, ctx } = context({ draftSuggestion: vi.fn().mockRejectedValue(new Error('down')) });
        expect(await runReportTool(args, ctx)).toMatchObject({ sent: false, shown: false });
        expect(admin.sendBrickReport).not.toHaveBeenCalled();
        expect(notes).toEqual([]);
    });

    it('is the only way an idea goes: one without a draft they can read is not sent', async () => {
        for (const sneaked of [{ kind: 'idea', area: 'files', effect: 'idea' }, { kind: 'idea', area: 'files', effect: 'idea', words: 'Sort by date', suggestion: { title: 'Sort' } }]) {
            const { admin, notes, ctx } = context();
            expect(await runReportTool(sneaked, ctx)).toMatchObject({ sent: false, error: expect.stringContaining('suggestion') });
            expect(admin.sendBrickReport).not.toHaveBeenCalled();
            expect(notes).toEqual([]);
        }
        expect(reportToolDefinition().function.description).toContain('An idea is never sent any other way');
        expect(reportToolDefinition().function.description).not.toContain('you have a clear idea that would make you more useful; ');
    });

    it('words the live message in the language of the suggestion', () => {
        expect(suggestionLiveText({ title: 'Sort files by date', now: 'sort files by date.' })).toBe('You can now sort files by date. Your suggestion helped. Thank you.');
        expect(suggestionLiveText({ title: 'ترتيب الملفات', now: 'ترتيب ملفاتك حسب التاريخ' })).toBe('يمكنك الآن ترتيب ملفاتك حسب التاريخ. ساعد اقتراحك. شكرًا لك.');
        expect(suggestionLiveText({ title: 'Sort files by date', now: '' })).toBe('Your suggestion “Sort files by date” is now live. Thank you.');
    });

    it('is told once, with what the game draws its buttons from', async () => {
        const notice = { key: 'a'.repeat(64), botId: 'brick-1', address: '@u:x', release: 'v1.45.0', idea: true, suggestion: { title: 'Sort files by date', now: 'sort files by date', link: '' } };
        const work = vi.fn(async (body: { action?: string }) => (body.action === 'claim' ? { notice } : {}));
        const say = vi.fn().mockResolvedValue(true);
        const said = saidNotices();
        await deliverReports(work, say, vi.fn(), 'v1.45.0', said);
        await deliverReports(work, say, vi.fn(), 'v1.45.0', said);
        expect(say).toHaveBeenCalledTimes(1);
        expect(say).toHaveBeenCalledWith('brick-1', '@u:x', 'You can now sort files by date. Your suggestion helped. Thank you.', notice.key, {
            [BRICK_HELPED_KEY]: { title: 'Sort files by date', link: '' },
        });
        expect(work).toHaveBeenCalledWith({ action: 'notice', key: notice.key });
    });
});
