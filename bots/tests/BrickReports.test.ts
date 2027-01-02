/**
 * "Send to the Universe team" (mock "Brick reports inbox"): every Brick has the tool in its direct messages, its notes are product-only and filled
 * from what the reply ran, the person's own words go only as a draft they send themselves, a note asked again carries the same reference, Orbit is
 * asked with the bot server's own token, and in a direct message the note rides on the words of the answer so the game shows "Sent to the
 * Universe team" under it with what was sent and Take it back.
 */
import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';

vi.mock('axios', () => ({
    default: { get: vi.fn(), post: vi.fn(), request: vi.fn(), isAxiosError: (error: any) => !!error?.isAxiosError },
    isAxiosError: (error: any) => !!error?.isAxiosError,
}));
import { fixNoticeWords } from '../server/ReportDelivery';
import { reasonsFor } from '../ai/ReportCodes';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../mcp/MCPConnector', () => ({ MCPConnector: { clearCache: vi.fn() } }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));
vi.mock('../services/CardPictures', () => ({
    CardPictureFinder: class {
        async findEach(items: unknown[], _budget: number, onResult: (index: number, result: unknown) => Promise<void>) {
            for (let index = 0; index < items.length; index++) {
                await onResult(index, index === 0 ? { thumbnail: { data: Buffer.from([0xff, 0xd8, 0xff, 0]), mime: 'image/jpeg', width: 256, height: 192 } } : { miss: 'no_image' });
            }
        }
    },
}));

import { AdminApiService, type OfferableApp } from '../server/AdminApiService';
import { BRICK_REPORTS_KEY, MatrixDmBridge, SOMEONE_JOINED_REVIEW_LINE } from '../matrix/MatrixDmBridge';
import { REPORT_TOOL, aboutAnApp, failureOf, isReportTool, newReportTurn, noteWhatRan, replyUse, reportSentText, reportToolDefinition, runReportTool, type ReportToolContext } from '../ai/ReportTools';
import type { BrickNote, ReportSentNote } from '../ai/BrickTools';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { buildReplyBlocks } from '../../libs/shared-utils/src/ReplyCards';

const request = axios.request as unknown as ReturnType<typeof vi.fn>;

const BRICK = '0b7c1d2e-1111-4222-8333-944455556666';
const BRICK_USER = `@bot_${BRICK}:matrix.test`;
const ALICE = '@alice:matrix.test';
const ROOM = '!dm:matrix.test';

afterEach(() => {
    vi.restoreAllMocks();
});

const kept = (over: Record<string, unknown> = {}) => ({
    sent: true as const,
    id: 'note-1',
    takeBackKey: 'key-1234567890abcdef',
    note: { kind: 'problem' as const, area: 'pages' as const, effect: 'stopped' as const, title: 'Failed: read_page', operation: 'read_page', failure: 'failed' as const, retried: false },
    ...over,
});

const CONNECTION = '5d1c2b3a-1111-4222-8333-944455556666';
/** A reply that read a page (it failed), then used an App that signed out, twice. */
function ranTurn(eventId = '$event-1') {
    const turn = newReportTurn(eventId);
    const sources = { apps: new Map([['Blue_Plover_binder_open', { connectionId: CONNECTION }]]), offered: new Set(['read_page', 'Blue_Plover_binder_open']) };
    noteWhatRan(turn, [{ name: 'read_page', result: { error: 'The page did not open' } }], sources);
    noteWhatRan(turn, [{ name: 'Blue_Plover_binder_open', args: { binder: 'kites' }, result: { success: false, error: 'Unauthorized: sign in again' } }], sources);
    noteWhatRan(turn, [{ name: 'Blue_Plover_binder_open', args: { binder: 'kites' }, result: { success: false, error: 'Unauthorized: sign in again' } }], sources);
    return turn;
}

const context = (over: Partial<ReportToolContext> = {}): ReportToolContext & { admin: { sendBrickReport: ReturnType<typeof vi.fn> } } =>
    ({
        admin: { sendBrickReport: vi.fn(async () => kept()) },
        botId: BRICK,
        personKey: 'person:uuid-alice',
        turn: ranTurn(),
        notes: [],
        context: { ownKey: false },
        ...over,
    }) as never;

const args = { kind: 'problem', area: 'pages', effect: 'stopped', step: 'read_page' };
const sentOf = (ctx: { admin: { sendBrickReport: ReturnType<typeof vi.fn> } }, call = 0) => ctx.admin.sendBrickReport.mock.calls[call][0] as Record<string, unknown>;

describe('The send_to_universe_team tool', () => {
    it('is one tool that says when to use it, that it replaces making a page as a report, and that it holds no words', () => {
        const tool = reportToolDefinition();
        expect(tool.function.name).toBe(REPORT_TOOL);
        expect(isReportTool('send_to_universe_team')).toBe(true);
        expect(isReportTool('offer_app')).toBe(false);
        expect(tool.function.description).toContain('Never make a page, document or file as a report instead.');
        expect(tool.function.description).toContain('The note holds no words');
        const parameters = tool.function.parameters as { required: string[]; properties: Record<string, unknown> };
        expect(parameters.required).toEqual(['kind', 'area', 'effect']);
        expect(Object.keys(parameters.properties).sort()).toEqual(['app', 'area', 'effect', 'kind', 'lookup', 'reason', 'step', 'words']);
    });

    it('a check that told the same thing again is one closed note about Checks and goals: no step, no words, whatever else the model said (mock "tell once", frame 6)', async () => {
        const ctx = context({ admin: { sendBrickReport: vi.fn(async () => kept({ note: { kind: 'problem', area: 'tasks', effect: 'slowed', title: 'Repeated an alert', operation: 'none', failure: 'repeated', retried: false } })) } });
        const result = await runReportTool({ kind: 'idea', area: 'pages', effect: 'idea', step: 'read_page', reason: 'repeated_alert', words: undefined, title: 'Postline key pl_7Hq2Xk9 again' }, ctx);
        expect(result).toMatchObject({ sent: true, title: 'Repeated an alert' });
        const sent = sentOf(ctx);
        expect(sent).toMatchObject({ kind: 'problem', area: 'tasks', operation: 'none', failure: 'repeated', retried: false });
        expect(sent).not.toHaveProperty('appConnectionId');
        expect(JSON.stringify(sent)).not.toMatch(/Postline|pl_7Hq2Xk9|read_page/);
        expect(ctx.notes).toEqual([expect.objectContaining({ kind: 'report', area: 'tasks', failure: 'repeated', title: 'Repeated an alert' })]);
        // Only the one closed reason is accepted: anything else is an ordinary note
        const other = context();
        await runReportTool({ ...args, reason: 'something else' }, other);
        expect(sentOf(other)).toMatchObject({ area: 'pages', failure: 'failed' });
    });

    it('the tool says the reason is for a check that repeated itself, and nothing else', () => {
        const parameters = reportToolDefinition().function.parameters as { properties: Record<string, { enum?: string[]; description?: string }> };
        expect(parameters.properties.reason.enum).toEqual(['repeated_alert']);
        expect(parameters.properties.area.enum).toContain('tasks');
        expect(parameters.properties.reason.description).toMatch(/repeating checks/);
    });

    it('a key or code in the words the person wants to send is hidden before Orbit sees them', async () => {
        const ctx = context();
        await runReportTool({ ...args, words: 'The alert repeated; key pl_7Hq2Xk9… and login code: 482913 were in it' }, ctx);
        expect(sentOf(ctx).draftWords).toBe('The alert repeated; key [hidden] and login code: [hidden] were in it');
    });

    it('fits long words to what Orbit keeps: whole sentences, else whole words, never cut inside one', async () => {
        const drafted = async (words: string) => {
            const ctx = context();
            await runReportTool({ ...args, words }, ctx);
            return sentOf(ctx).draftWords as string;
        };
        const short = 'The job ended and still blocks a new one.';
        expect(await drafted(short)).toBe(short);
        const exact = 'x'.repeat(279) + '.';
        expect(await drafted(exact)).toBe(exact);
        const first = `The old job ended without finishing ${'and then nothing happened '.repeat(6)}at all.`;
        expect(await drafted(`${first} It then blocked a new job, and after I approved the card it said I already have a job from an earlier ask, so nothing started.`)).toBe(first);
        // One long sentence: the last whole word, and Orbit writes "…" as three dots
        const long = await drafted('blocked '.repeat(60));
        expect(long).toBe(`${'blocked '.repeat(34).trim()}…`);
        expect(long.normalize('NFKC').length).toBeLessThanOrEqual(280);
        // A dot inside a number is not the end of a sentence
        expect(await drafted(`${'a'.repeat(200)} version 1.5 ${'b '.repeat(60)}`)).toMatch(/b…$/);
    });

    it('fits the words as Orbit will rewrite them, so a character that becomes several never pushes one past the limit', async () => {
        const drafted = async (words: string) => {
            const ctx = context();
            await runReportTool({ ...args, words }, ctx);
            const out = sentOf(ctx).draftWords as string;
            // What is shown is what Orbit keeps: rewriting it again changes nothing but "…", and it is inside the limit
            expect(out.replace(/…$/, '').normalize('NFKC')).toBe(out.replace(/…$/, ''));
            expect(Array.from(out.normalize('NFKC')).length).toBeLessThanOrEqual(280);
            return out;
        };
        // 272 characters as typed, 285 once "ﬁ" is written as two letters
        expect(await drafted('The \uFB01le was blocked. '.repeat(13))).toBe('The file was blocked. '.repeat(12).trim());
        const arabic = await drafted('\uFEFB شيء '.repeat(47));
        expect(arabic.replace(/…$/, '').split(' ').every((word) => word === 'لا' || word === 'شيء')).toBe(true);
        expect(await drafted('作業が止まりました！'.repeat(40))).toBe('作業が止まりました!'.repeat(28));
        const unspaced = await drafted('作業が止まりました'.repeat(40));
        expect('作業が止まりました'.repeat(40).startsWith(unspaced.slice(0, -1))).toBe(true);
        expect(unspaced).toMatch(/…$/);
        // A letter and the mark on it are never parted
        expect(await drafted('q\u0301'.repeat(200))).toBe(`${'q\u0301'.repeat(138)}…`);
    });

    it('sends only fixed fields, filled from what the reply ran, and keeps the note for the line under the answer', async () => {
        const ctx = context();
        const result = await runReportTool({ ...args, title: 'Cannot open Blue Plover binder', tried: 'Alice asked about the Blue Plover binder' }, ctx);
        expect(result).toMatchObject({ sent: true, title: 'Failed: read_page' });
        const sent = sentOf(ctx);
        expect(sent).toEqual({
            botId: BRICK,
            personKey: 'person:uuid-alice',
            ref: expect.stringMatching(/^[0-9a-f]{64}$/),
            kind: 'problem',
            area: 'pages',
            operation: 'read_page',
            code: 'page_read_failed',
            failure: 'failed',
            retried: false,
            effect: 'stopped',
            context: { ownKey: false },
        });
        // Nothing the model wrote and nothing a tool gave back goes
        expect(JSON.stringify(sent)).not.toMatch(/Blue Plover|asked about|did not open/i);
        expect(ctx.notes).toEqual([expect.objectContaining({ kind: 'report', id: 'note-1', key: 'key-1234567890abcdef', title: 'Failed: read_page', ref: sent.ref })]);
    });

    it('an App is only "app" with its connection, never its tool name; signed out and tried again come from what it answered', async () => {
        const ctx = context();
        await runReportTool({ kind: 'problem', area: 'apps', effect: 'stopped' }, ctx);
        const sent = sentOf(ctx);
        expect(sent).toMatchObject({ operation: 'app', appConnectionId: CONNECTION, failure: 'signed_out', retried: true });
        expect(JSON.stringify(sent)).not.toMatch(/Plover|binder|Unauthorized/i);
    });

    it('a step the reply was not offered (a name the model made up) is never what a note is about', async () => {
        const turn = newReportTurn('$e');
        noteWhatRan(turn, [{ name: 'cannot_open_blue_plover_binder', result: { error: 'x' } }], { apps: new Map(), offered: new Set(['read_page']) });
        expect(turn.steps).toEqual([]);
        const ctx = context({ turn });
        await runReportTool({ kind: 'problem', area: 'other', effect: 'slowed', step: 'cannot_open_blue_plover_binder' }, ctx);
        expect(sentOf(ctx)).toMatchObject({ operation: 'none', failure: 'failed' });
    });

    it('an Instant App is "app" too: its tool name (maker and id) never goes', async () => {
        const turn = newReportTurn('$e');
        noteWhatRan(turn, [{ name: 'instant_app_exa_search_1a2b3c4d', result: { error: 'Request timed out' } }], { apps: new Map(), offered: new Set(['instant_app_exa_search_1a2b3c4d']) });
        expect(turn.steps).toEqual([{ name: 'instant_app_exa_search_1a2b3c4d', operation: 'app', failure: 'timed_out' }]);
        const ctx = context({ turn });
        await runReportTool({ kind: 'problem', area: 'apps', effect: 'stopped' }, ctx);
        expect(sentOf(ctx)).toMatchObject({ operation: 'app', failure: 'timed_out' });
        expect(JSON.stringify(sentOf(ctx))).not.toMatch(/exa|1a2b/);
    });

    it('a short exact phrase from the chat never reaches Orbit, in any field the model fills (GPT G1)', async () => {
        const phrase = 'meet Sam at noon';
        const ctx = context();
        await runReportTool({ kind: 'problem', area: 'chat', effect: 'slowed', title: phrase, tried: phrase, stopped: phrase, idea: phrase, step: phrase }, ctx);
        expect(JSON.stringify(sentOf(ctx))).not.toContain('Sam');
    });

    describe('what failed earlier in the chat (a note sent a reply later, or after the automatic second try)', () => {
        const sources = { apps: new Map(), offered: new Set(['make_artifact', 'use_computer']) };
        const menu = { title: 'Menu', kind: 'page', content: '<h1>Menu</h1>' };
        const failed = (chat: string, result: unknown = { error: 'cut', cutOff: true }, args: unknown = menu) => {
            const turn = newReportTurn('$first', chat);
            noteWhatRan(turn, [{ name: 'make_artifact', args, result }], sources);
            return turn;
        };
        const later = async (chat: string, over: Record<string, unknown> = {}, again = false) => {
            const ctx = context({ turn: newReportTurn('$later', chat, again) });
            await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped', ...over }, ctx);
            return sentOf(ctx);
        };

        it('a cut-off page has its own reason, and a later note still names it', async () => {
            const turn = failed('brick|dm|a');
            expect(turn.steps[0]).toMatchObject({ operation: 'make_artifact', failure: 'failed', code: 'make_artifact_cut_off' });
            expect(await later('brick|dm|a')).toMatchObject({ operation: 'make_artifact', failure: 'failed', code: 'make_artifact_cut_off', retried: false });
            expect(await later('brick|dm|a', {}, true)).toMatchObject({ code: 'make_artifact_cut_off', retried: true });
        });

        it('a page whose save nobody confirmed has its own reason, however it failed', () => {
            for (const [error, failure] of [['Universe did not confirm it', 'failed'], ['Universe did not answer in time', 'timed_out']] as const) {
                const turn = failed('brick|dm|unsure', { error, unconfirmed: true });
                expect(turn.steps[0]).toMatchObject({ operation: 'make_artifact', failure, code: 'make_artifact_unconfirmed', run: { unconfirmed: true } });
                expect(reasonsFor('make_artifact', failure)).toContain('make_artifact_unconfirmed');
            }
        });

        it('a cut-off write carries how the reply was used, now and a reply later; other steps carry none', async () => {
            const turn = newReportTurn('$first', 'brick|dm|use');
            turn.cutReply = replyUse(8192, 8192, 5900);
            noteWhatRan(turn, [{ name: 'make_artifact', result: { error: 'cut', cutOff: true } }, { name: 'use_computer', result: { error: 'x' } }], sources);
            expect(turn.steps[0].reply).toEqual({ used: 8192, limit: 8192, thinking: 5900 });
            expect(turn.steps[1].reply).toBeUndefined();
            expect((await later('brick|dm|use', { area: 'pages' })).context).toBeDefined();
            const ctx = context({ turn, context: { ownKey: false } });
            await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped', step: 'make_artifact' }, ctx);
            expect(sentOf(ctx).context).toEqual({ ownKey: false, reply: { used: 8192, limit: 8192, thinking: 5900 } });
            // A provider that does not say how much was thinking: no number is made up
            expect(replyUse(900, 1024, undefined)).toEqual({ used: 900, limit: 1024 });
            expect(replyUse(undefined, 1024, 10)).toBeUndefined();
        });

        it('carries the times, the status, the steps before and the kind of model, and never says an unknown save worked afterwards', async () => {
            vi.spyOn(Date, 'now').mockReturnValue(100_000);
            const turn = newReportTurn('$first', 'brick|dm|run');
            turn.startedAt = 59_000;
            turn.firstMs = 900;
            turn.ai = { type: 'openai', custom: true };
            noteWhatRan(turn, [{ name: 'use_computer', result: { started: true } }], sources);
            noteWhatRan(turn, [{ name: 'make_artifact', args: menu, result: { error: 'Orbit could not be reached.', status: 503, unconfirmed: true } }], sources);
            const ctx = context({ turn, context: { ownKey: true } });
            await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped', step: 'make_artifact' }, ctx);
            expect(sentOf(ctx).context).toEqual({ ownKey: true, ai: { type: 'openai', custom: true }, run: { ms: 41_000, firstMs: 900, http: 503, before: ['use_computer'], unconfirmed: true } });
            noteWhatRan(turn, [{ name: 'make_artifact', args: menu, result: { success: true } }], sources);
            const after = context({ turn, context: { ownKey: true } });
            await runReportTool({ kind: 'problem', area: 'pages', effect: 'slowed' }, after);
            expect(sentOf(after).context).toMatchObject({ run: { http: 503, unconfirmed: true } });
            expect((sentOf(after).context as { run: { workedLater?: boolean } }).run.workedLater).toBeUndefined();
        });

        it('says who set the reply limit only with the limit itself', () => {
            expect(replyUse(900, 1024, undefined, 'brick')).toEqual({ used: 900, limit: 1024, by: 'brick' });
            expect(replyUse(900, undefined, undefined, 'brick')).toEqual({ used: 900 });
        });

        it('a note a reply later says the step worked since', async () => {
            failed('brick|dm|since');
            const turn = newReportTurn('$retry', 'brick|dm|since', true);
            // The same page, built again shorter in the second try of the same request
            noteWhatRan(turn, [{ name: 'make_artifact', args: { ...menu, content: '<h1>M</h1>' }, result: { success: true } }], sources);
            const ctx = context({ turn });
            await runReportTool({ kind: 'problem', area: 'pages', effect: 'slowed' }, ctx);
            expect(sentOf(ctx)).toMatchObject({ code: 'make_artifact_cut_off', context: { run: { workedLater: true } } });
        });

        it('a call that only waits for the person’s OK did nothing: the failure stays, and nothing says it worked since', async () => {
            const waiting = { status: 'waiting_for_ok', message: 'A card asking for the person’s OK was shown in this chat. Nothing was done yet.' };
            const turn = failed('brick|dm|wait');
            noteWhatRan(turn, [{ name: 'make_artifact', args: menu, result: waiting }], sources);
            const now = context({ turn });
            await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped', step: 'make_artifact' }, now);
            expect(sentOf(now)).toMatchObject({ code: 'make_artifact_cut_off', retried: false });
            expect((sentOf(now).context as { run?: { workedLater?: boolean } } | undefined)?.run?.workedLater).toBeUndefined();
            // A reply later, where all that ran is the wait
            const next = newReportTurn('$next', 'brick|dm|wait', true);
            noteWhatRan(next, [{ name: 'make_artifact', args: menu, result: waiting }], sources);
            const ctx = context({ turn: next });
            await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped' }, ctx);
            expect(sentOf(ctx)).toMatchObject({ operation: 'make_artifact', code: 'make_artifact_cut_off' });
        });

        it('a failure still open comes before one the second try has since done', async () => {
            failed('brick|dm|two', { error: 'Too large. Nothing was saved.' }, { ...menu, title: 'Prices' });
            failed('brick|dm|two');
            noteWhatRan(newReportTurn('$retry', 'brick|dm|two', true), [{ name: 'make_artifact', args: menu, result: { saved: true } }], sources);
            const sent = await later('brick|dm|two');
            expect(sent).toMatchObject({ code: 'make_artifact_failed' });
            expect((sent.context as { run?: { workedLater?: boolean } } | undefined)?.run?.workedLater).toBeUndefined();
        });

        it('times a failed step to when it ended, not to when the slowest call beside it did', () => {
            vi.spyOn(Date, 'now').mockReturnValue(100_000);
            const turn = newReportTurn('$first', 'brick|dm|ended');
            turn.startedAt = 59_000;
            noteWhatRan(turn, [{ name: 'make_artifact', args: menu, result: { error: 'x' }, endedAt: 60_000 }], sources);
            expect(turn.steps[0].run).toMatchObject({ ms: 1_000 });
        });

        it('carries the model the step failed on, not the one the note is sent from, and none where the first was never known', async () => {
            const on = (chat: string, model: string | undefined, ownKey: boolean | undefined) => {
                const turn = newReportTurn('$first', chat);
                if (model !== undefined) turn.model = model;
                if (ownKey !== undefined) turn.ownKey = ownKey;
                noteWhatRan(turn, [{ name: 'make_artifact', args: menu, result: { error: 'cut', cutOff: true } }], sources);
                return turn;
            };
            const noteFrom = async (turn: ReturnType<typeof newReportTurn>, model: string, ownKey: boolean) => {
                const ctx = context({ turn, context: { ownKey, model, gameVersion: 'v1.44.3' } });
                await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped' }, ctx);
                return sentOf(ctx).context;
            };
            // Failed on A, reported from a reply on B and on the owner's key
            on('brick|dm|models', 'maker/model-a', false);
            expect(await noteFrom(newReportTurn('$later', 'brick|dm|models'), 'maker/model-b', true)).toMatchObject({ model: 'maker/model-a', ownKey: false, gameVersion: 'v1.44.3' });
            // Never known for the failure: nothing is said, neither the model nor whose key
            on('brick|dm|unknown', undefined, undefined);
            const unknown = await noteFrom(newReportTurn('$later', 'brick|dm|unknown'), 'maker/model-b', false);
            expect(unknown).not.toHaveProperty('model');
            expect(unknown).not.toHaveProperty('ownKey');
            // The same reply: what it ran on is what it says
            expect(await noteFrom(on('brick|dm|same-reply', 'maker/model-a', false), 'maker/model-a', false)).toMatchObject({ model: 'maker/model-a', ownKey: false });
        });

        it('is never pinned on another part of Universe, another person, or a note that is no problem', async () => {
            failed('brick|dm|b');
            expect(await later('brick|dm|b', { area: 'computer' })).toMatchObject({ operation: 'none' });
            expect(await later('brick|dm|someone-else')).toMatchObject({ operation: 'none' });
            expect(await later('brick|dm|b', { kind: 'idea', effect: 'idea' })).toMatchObject({ operation: 'none' });
        });

        it('ends when the same work is done in a new reply, not in the second try, and after half an hour', async () => {
            failed('brick|dm|c');
            noteWhatRan(newReportTurn('$retry', 'brick|dm|c', true), [{ name: 'make_artifact', args: menu, result: { saved: true } }], sources);
            // Still there for a note about it, but no longer shown as open
            expect(await later('brick|dm|c')).toMatchObject({ code: 'make_artifact_cut_off', context: { run: { workedLater: true } } });
            noteWhatRan(newReportTurn('$next', 'brick|dm|c'), [{ name: 'make_artifact', args: menu, result: { saved: true } }], sources);
            expect(await later('brick|dm|c')).toMatchObject({ operation: 'none' });
            failed('brick|dm|d');
            vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60 * 1000);
            expect(await later('brick|dm|d')).toMatchObject({ operation: 'none' });
        });
    });

    describe('another job of the same tool is not this one done after all (review of game #2542)', () => {
        const sources = { apps: new Map(), offered: new Set(['make_artifact', 'change_artifact']) };
        const pageA = { title: 'Page A', kind: 'page', content: 'secret words of A' };
        const pageB = { title: 'Page B', kind: 'page', content: 'secret words of B' };
        const unsaved = { error: 'Universe did not confirm it', unconfirmed: true };
        const refused = { error: 'Too large. Nothing was saved.' };
        const saved = { success: true };
        const report = async (turn: ReturnType<typeof newReportTurn>, over: Record<string, unknown> = {}) => {
            const ctx = context({ turn, context: { ownKey: false } });
            await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped', ...over }, ctx);
            return sentOf(ctx) as { code?: string; retried: boolean; context?: { run?: { workedLater?: boolean; unconfirmed?: boolean } } };
        };

        it('page B saving leaves page A unconfirmed, whether or not the note names the step, and nothing of either page is sent', async () => {
            for (const over of [{}, { step: 'make_artifact' }]) {
                const turn = newReportTurn('$ab', 'brick|dm|ab');
                noteWhatRan(turn, [{ name: 'make_artifact', args: pageA, result: unsaved }], sources);
                noteWhatRan(turn, [{ name: 'make_artifact', args: pageB, result: saved }], sources);
                const sent = await report(turn, over);
                expect(sent).toMatchObject({ code: 'make_artifact_unconfirmed', retried: false, context: { run: { unconfirmed: true } } });
                expect(sent.context?.run?.workedLater).toBeUndefined();
                expect(JSON.stringify(sent)).not.toMatch(/secret words|Page A|Page B|"work"|"thing"/);
            }
        });

        it('a save nobody confirmed stays unknown: another page of the same title, or the very same ask, has no receipt for it', async () => {
            for (const [chat, args] of [['brick|dm|title', { ...pageA, content: 'another page' }], ['brick|dm|same', pageA]] as const) {
                const first = newReportTurn('$one', chat);
                noteWhatRan(first, [{ name: 'make_artifact', args: pageA, result: unsaved }], sources);
                noteWhatRan(first, [{ name: 'make_artifact', args, result: saved }], sources);
                const now = await report(first);
                expect(now).toMatchObject({ code: 'make_artifact_unconfirmed' });
                expect(now.context?.run?.workedLater).toBeUndefined();
                // A later reply's success, or a failure of the same ask that is then done, leaves it remembered
                noteWhatRan(newReportTurn('$two', chat), [{ name: 'make_artifact', args, result: refused }], sources);
                noteWhatRan(newReportTurn('$three', chat), [{ name: 'make_artifact', args, result: saved }], sources);
                const after = await report(newReportTurn('$four', chat));
                expect(after).toMatchObject({ code: 'make_artifact_unconfirmed' });
                expect(after.context?.run?.workedLater).toBeUndefined();
            }
        });

        it('a retry of a save that surely failed records that it worked, and the open one is the one reported when another recovered', async () => {
            const turn = newReportTurn('$retry', 'brick|dm|retry');
            noteWhatRan(turn, [{ name: 'make_artifact', args: pageA, result: refused }], sources);
            noteWhatRan(turn, [{ name: 'make_artifact', args: { ...pageA, content: 'shorter' }, result: saved }], sources);
            expect((await report(turn)).context?.run?.workedLater).toBe(true);
            // A second page fails and is never saved: it is the open one, whatever recovered around it
            noteWhatRan(turn, [{ name: 'change_artifact', args: { id: 'b', edits: [] }, result: { error: 'no' } }], sources);
            noteWhatRan(turn, [{ name: 'make_artifact', args: pageB, result: { error: 'no' } }], sources);
            noteWhatRan(turn, [{ name: 'make_artifact', args: pageB, result: saved }], sources);
            expect(await report(turn)).toMatchObject({ code: 'change_artifact_failed', retried: false });
        });

        it("a later reply's other work does not erase what is still unknown", async () => {
            const first = newReportTurn('$one', 'brick|dm|keep');
            noteWhatRan(first, [{ name: 'make_artifact', args: pageA, result: unsaved }], sources);
            noteWhatRan(newReportTurn('$two', 'brick|dm|keep'), [{ name: 'make_artifact', args: pageB, result: saved }], sources);
            const after = await report(newReportTurn('$three', 'brick|dm|keep'));
            expect(after).toMatchObject({ code: 'make_artifact_unconfirmed' });
            expect(after.context?.run?.workedLater).toBeUndefined();
            // A second failure that is later done leaves the first still remembered
            noteWhatRan(newReportTurn('$four', 'brick|dm|keep'), [{ name: 'make_artifact', args: pageB, result: { error: 'no' } }], sources);
            noteWhatRan(newReportTurn('$five', 'brick|dm|keep'), [{ name: 'make_artifact', args: pageB, result: saved }], sources);
            expect(await report(newReportTurn('$six', 'brick|dm|keep'))).toMatchObject({ code: 'make_artifact_unconfirmed' });
        });

        it('with arguments nobody could read, nothing is taken as the same job', async () => {
            const turn = newReportTurn('$none', 'brick|dm|none');
            noteWhatRan(turn, [{ name: 'make_artifact', result: unsaved }], sources);
            noteWhatRan(turn, [{ name: 'make_artifact', result: saved }], sources);
            const sent = await report(turn);
            expect(sent).toMatchObject({ code: 'make_artifact_unconfirmed', retried: false });
            expect(sent.context?.run?.workedLater).toBeUndefined();
        });
    });

    it('with no step, how it failed comes from the kind', async () => {
        for (const [kind, failure] of [['cant_do', 'missing_ability'], ['friction', 'corrected'], ['idea', 'idea']] as const) {
            const ctx = context();
            await runReportTool({ kind, area: 'chat', effect: 'slowed' }, ctx);
            expect(sentOf(ctx)).toMatchObject({ operation: 'none', failure });
        }
    });

    describe('an App the Brick could not use (8 Dec: Linear connected, not switched on for the Brick, so no tool of it ran)', () => {
        const LINEAR_CONNECTION = '7ed8b35e-1111-4222-8333-944455556666';
        const app = (over: Partial<OfferableApp> = {}): OfferableApp => ({ key: 'linear', name: 'Linear', blurb: 'Issues', kind: 'listed', connectionId: LINEAR_CONNECTION, connected: true, usable: false, ...over });
        const withApps = (apps: OfferableApp[] | Error, over: Partial<ReportToolContext> = {}) => {
            const appsOfferableFor = vi.fn(async () => {
                if (apps instanceof Error) throw apps;
                return apps;
            });
            const ctx = context({ turn: newReportTurn('$event-2'), userId: 'uuid-alice', admin: { sendBrickReport: vi.fn(async () => kept()), appsOfferableFor } as never, ...over });
            return Object.assign(ctx, { appsOfferableFor });
        };
        const aboutLinear = { kind: 'problem', area: 'chat', effect: 'stopped', app: 'linear' };

        it('the note says "not allowed" and carries the App\'s catalog key and connection, nothing the model or the chat wrote', async () => {
            const ctx = withApps([app()]);
            await runReportTool({ ...aboutLinear, words: undefined, title: 'Linear says my key is bad', tried: 'asked for the Linear issue SHU-48' }, ctx);
            expect(ctx.appsOfferableFor).toHaveBeenCalledWith(BRICK, 'uuid-alice');
            const sent = sentOf(ctx);
            expect(sent).toEqual({
                botId: BRICK,
                personKey: 'person:uuid-alice',
                ref: expect.stringMatching(/^[0-9a-f]{64}$/),
                kind: 'problem',
                // The area is the App's, whatever the model picked
                area: 'apps',
                operation: 'app:linear',
                code: 'app_not_allowed',
                appConnectionId: LINEAR_CONNECTION,
                failure: 'not_allowed',
                retried: false,
                effect: 'stopped',
                context: { ownKey: false },
            });
            expect(JSON.stringify(sent)).not.toMatch(/key is bad|SHU-48|asked for/i);
        });

        it('connected but not working is signed out; never connected is "can\'t do it yet"', async () => {
            const signedOut = withApps([app({ connected: false })]);
            await runReportTool(aboutLinear, signedOut);
            expect(sentOf(signedOut)).toMatchObject({ operation: 'app:linear', failure: 'signed_out' });
            const none = withApps([app({ connected: false, connectionId: null })]);
            await runReportTool({ ...aboutLinear, kind: 'cant_do' }, none);
            const sent = sentOf(none);
            expect(sent).toMatchObject({ operation: 'app:linear', failure: 'missing_ability' });
            expect(sent).not.toHaveProperty('appConnectionId');
        });

        it('only an App on Brick\'s own list that it cannot use: a made-up key, an App it may use, or no list name nothing', async () => {
            for (const apps of [[app()], [app({ usable: true })], new Error('Orbit said no')]) {
                const ctx = withApps(apps);
                await runReportTool({ ...aboutLinear, app: apps instanceof Error ? 'linear' : apps === undefined ? '' : 'some-made-up-key' }, ctx);
                expect(sentOf(ctx)).toMatchObject({ operation: 'none', failure: 'failed', area: 'chat' });
            }
            const usable = withApps([app({ usable: true })]);
            await runReportTool(aboutLinear, usable);
            expect(sentOf(usable)).toMatchObject({ operation: 'none', failure: 'failed' });
            const unreachable = withApps(new Error('Orbit said no'));
            await runReportTool(aboutLinear, unreachable);
            expect(sentOf(unreachable)).toMatchObject({ operation: 'none', failure: 'failed' });
            // Never asked without an App named, or without the person to ask for
            const unnamed = withApps([app()]);
            await runReportTool({ kind: 'problem', area: 'apps', effect: 'stopped' }, unnamed);
            expect(unnamed.appsOfferableFor).not.toHaveBeenCalled();
            const nobody = withApps([app()], { userId: undefined });
            await runReportTool(aboutLinear, nobody);
            expect(nobody.appsOfferableFor).not.toHaveBeenCalled();
        });

        it('a step the note names wins; an App named beside a step that merely failed last is the App\'s note', async () => {
            const named = withApps([app()], { turn: ranTurn() });
            await runReportTool({ ...aboutLinear, step: 'read_page' }, named);
            expect(sentOf(named)).toMatchObject({ operation: 'read_page', failure: 'failed' });
            expect(named.appsOfferableFor).not.toHaveBeenCalled();
            const beside = withApps([app()], { turn: ranTurn() });
            await runReportTool(aboutLinear, beside);
            expect(sentOf(beside)).toMatchObject({ operation: 'app:linear', failure: 'not_allowed' });
        });

        it('ideas, friction and repeated alerts are never about an App; two Apps\' notes are two notes', async () => {
            const idea = withApps([app()]);
            await runReportTool({ ...aboutLinear, kind: 'idea', effect: 'idea' }, idea);
            expect(sentOf(idea)).toMatchObject({ operation: 'none', failure: 'idea' });
            const repeated = withApps([app()]);
            await runReportTool({ ...aboutLinear, reason: 'repeated_alert' }, repeated);
            expect(sentOf(repeated)).toMatchObject({ failure: 'repeated', area: 'tasks' });
            const both = withApps([app(), app({ key: 'notion', name: 'Notion', connectionId: null, connected: false })]);
            await runReportTool(aboutLinear, both);
            await runReportTool({ ...aboutLinear, app: 'notion' }, both);
            expect(both.admin.sendBrickReport).toHaveBeenCalledTimes(2);
            expect(sentOf(both, 0).ref).not.toBe(sentOf(both, 1).ref);
        });

        it('one answer per App for the whole reply: a lookup that fails first never gives a second note when it works later (CodeRabbit)', async () => {
            let calls = 0;
            const appsOfferableFor = vi.fn(async () => {
                calls += 1;
                if (calls === 1) throw new Error('Orbit said no');
                return [app()];
            });
            const ctx = context({ turn: newReportTurn('$event-2'), userId: 'uuid-alice', admin: { sendBrickReport: vi.fn(async () => kept()), appsOfferableFor } as never });
            const first = await runReportTool(aboutLinear, ctx);
            expect(first.sent).toBe(true);
            // Asked again in the same reply (with words this time): the same note, not a second one, and Orbit is not asked again
            const again = await runReportTool({ ...aboutLinear, words: 'Linear would not let it in' }, ctx);
            expect(appsOfferableFor).toHaveBeenCalledTimes(1);
            expect(ctx.admin.sendBrickReport).not.toHaveBeenCalledWith(expect.objectContaining({ operation: 'app:linear' }));
            expect(ctx.admin.sendBrickReport.mock.calls.filter((call) => !('draftWords' in (call[0] as object)))).toHaveLength(1);
            expect(again).toBeDefined();
        });

        it('two calls side by side share one lookup, and another App is asked about on its own (CodeRabbit)', async () => {
            let release: () => void = () => undefined;
            const wait = new Promise<void>((resolve) => (release = resolve));
            const appsOfferableFor = vi.fn(async () => {
                await wait;
                return [app(), app({ key: 'notion', name: 'Notion', connectionId: null, connected: false })];
            });
            const ctx = context({ turn: newReportTurn('$event-2'), userId: 'uuid-alice', admin: { sendBrickReport: vi.fn(async () => kept()), appsOfferableFor } as never });
            const sides = Promise.all([runReportTool(aboutLinear, ctx), runReportTool({ ...aboutLinear, app: ' Linear ' }, ctx), runReportTool({ ...aboutLinear, app: 'notion' }, ctx)]);
            release();
            await sides;
            // Linear once (the second call's key is the same App), Notion on its own
            expect(appsOfferableFor).toHaveBeenCalledTimes(2);
            expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(2);
            expect(ctx.admin.sendBrickReport.mock.calls.map((call) => (call[0] as { operation: string }).operation).sort()).toEqual(['app:linear', 'app:notion']);
        });

        it('says so in the tool\'s own words, and the key can be told by case', () => {
            const text = JSON.stringify(reportToolDefinition());
            expect(text).toContain('"app"');
            expect(text).toContain('Apps');
            expect(aboutAnApp(' LINEAR ', [app()])).toMatchObject({ operation: 'app:linear', failure: 'not_allowed' });
            expect(aboutAnApp(undefined, [app()])).toBeUndefined();
            expect(aboutAnApp('linear', [app({ key: 'Odd Key!' })])).toBeUndefined();
            // GitHub and ready-made Apps go by their key too, with the connection: Orbit names them from its own lists
            expect(aboutAnApp('github', [app({ key: 'github', name: 'GitHub' })])).toMatchObject({ operation: 'app:github', appConnectionId: LINEAR_CONNECTION, failure: 'not_allowed' });
            expect(aboutAnApp('notion', [app({ key: 'notion', kind: 'readyMade' })])).toMatchObject({ operation: 'app:notion', appConnectionId: LINEAR_CONNECTION });
            // A key that is not shaped like an App key is just "an App", with the connection
            expect(aboutAnApp('Odd Key!', [app({ key: 'Odd Key!' })])).toMatchObject({ operation: 'app', appConnectionId: LINEAR_CONNECTION });
        });
    });

    it('an App that writes its failure as text, with no error flag, failed; text that worked did not', () => {
        expect(failureOf([{ type: 'text', text: 'Error: the sheet was not found' }])).toBe('failed');
        expect(failureOf({ content: [{ type: 'text', text: 'Error: Unauthorized, sign in again' }] })).toBe('signed_out');
        expect(failureOf([{ type: 'text', text: 'Here are your three rows' }])).toBeNull();
        expect(failureOf({ content: [{ type: 'text', text: 'Done' }] })).toBeNull();
    });

    it('the note names the App that ran the call, not the first one listed under its tool name', () => {
        const other = '6e2d3c4b-2222-4333-8444-a55566667777';
        const turn = newReportTurn('$event-1');
        const sources = { apps: new Map([['Blue_Plover_binder_open', { connectionId: CONNECTION }]]), offered: new Set(['Blue_Plover_binder_open']) };
        noteWhatRan(turn, [{ name: 'Blue_Plover_binder_open', result: { error: 'boom' }, ranOn: other }], sources);
        noteWhatRan(turn, [{ name: 'Blue_Plover_binder_open', result: { error: 'boom' }, ranOn: null }], sources);
        noteWhatRan(turn, [{ name: 'Blue_Plover_binder_open', result: { error: 'boom' } }], sources);
        expect(turn.steps.map((step) => step.appConnectionId)).toEqual([other, undefined, CONNECTION]);
    });

    it('two batches whose parts ran on different Apps are two notes; the same Apps again is one (CodeRabbit)', async () => {
        const other = '6e2d3c4b-2222-4333-8444-a55566667777';
        const third = '7f3e4d5c-3333-4444-8555-b66677778888';
        const turn = newReportTurn('$event-1');
        const sources = { apps: new Map([['COMPOSIO_MULTI_EXECUTE_TOOL', { connectionId: CONNECTION }]]), offered: new Set(['COMPOSIO_MULTI_EXECUTE_TOOL']) };
        const failed = { success: false, error: 'Something broke' };
        noteWhatRan(turn, [{ name: 'COMPOSIO_MULTI_EXECUTE_TOOL', result: failed, ranOn: [CONNECTION, other] }], sources);
        const ctx = context({ turn });
        ctx.admin.sendBrickReport.mockResolvedValueOnce(kept({ id: 'note-a' })).mockResolvedValueOnce(kept({ id: 'note-b' }));
        await runReportTool({ ...args, area: 'apps', step: 'COMPOSIO_MULTI_EXECUTE_TOOL' }, ctx);
        // Neither App is named: parts ran on both
        expect(sentOf(ctx, 0)).toMatchObject({ operation: 'app' });
        expect(sentOf(ctx, 0).appConnectionId).toBeUndefined();
        noteWhatRan(turn, [{ name: 'COMPOSIO_MULTI_EXECUTE_TOOL', result: failed, ranOn: [CONNECTION, third] }], sources);
        expect(await runReportTool({ ...args, area: 'apps', step: 'COMPOSIO_MULTI_EXECUTE_TOOL' }, ctx)).toMatchObject({ sent: true });
        expect(sentOf(ctx, 1).ref).not.toBe(sentOf(ctx, 0).ref);
        noteWhatRan(turn, [{ name: 'COMPOSIO_MULTI_EXECUTE_TOOL', result: failed, ranOn: [CONNECTION, other] }], sources);
        expect(await runReportTool({ ...args, area: 'apps', step: 'COMPOSIO_MULTI_EXECUTE_TOOL' }, ctx)).toMatchObject({ note: expect.stringContaining('Already sent') });
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(2);
    });

    it('a note that did not go is never sent again in the same reply, and counts toward the reply\'s notes', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const lost = context();
        lost.admin.sendBrickReport.mockRejectedValue(new Error('socket hang up'));
        const first = await runReportTool(args, lost);
        expect(first).toMatchObject({ sent: false, uncertain: true });
        expect(await runReportTool(args, lost)).toEqual(first);
        expect(lost.admin.sendBrickReport).toHaveBeenCalledTimes(2);
        const refused = context();
        refused.admin.sendBrickReport.mockResolvedValue({ sent: false, reason: 'refused' });
        await runReportTool(args, refused);
        await runReportTool(args, refused);
        expect(refused.admin.sendBrickReport).toHaveBeenCalledTimes(1);
        // Two notes that did not go fill the reply: a third is not sent
        await runReportTool({ kind: 'idea', area: 'chat', effect: 'idea' }, refused);
        expect(await runReportTool({ kind: 'cant_do', area: 'voice', effect: 'stopped' }, refused)).toMatchObject({ note: expect.stringContaining('Enough notes') });
        expect(refused.admin.sendBrickReport).toHaveBeenCalledTimes(2);
    });

    it('two notes that fail side by side are both remembered: neither is sent again, and both count (CodeRabbit)', async () => {
        const ctx = context();
        ctx.admin.sendBrickReport.mockResolvedValue({ sent: false, reason: 'refused' });
        const idea = { kind: 'idea', area: 'chat', effect: 'idea' };
        const cantDo = { kind: 'cant_do', area: 'voice', effect: 'stopped' };
        await Promise.all([runReportTool(idea, ctx), runReportTool(cantDo, ctx)]);
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(2);
        await runReportTool(idea, ctx);
        await runReportTool(cantDo, ctx);
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(2);
        expect(await runReportTool({ kind: 'friction', area: 'memory', effect: 'slowed' }, ctx)).toMatchObject({ note: expect.stringContaining('Enough notes') });
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(2);
    });

    it('reads how a step ended from its answer, never from its content', () => {
        expect(failureOf({ text: 'Your meeting with Dr. Smith was not allowed to move' })).toBeNull();
        expect(failureOf('All good')).toBeNull();
        expect(failureOf(undefined)).toBe('no_result');
        expect(failureOf([])).toBe('no_result');
        expect(failureOf({ error: 'Request timed out' })).toBe('timed_out');
        expect(failureOf({ success: false, error: 'Unauthorized' })).toBe('signed_out');
        expect(failureOf({ success: false, error: 'Forbidden' })).toBe('not_allowed');
        expect(failureOf({ success: false, error: 'Something broke' })).toBe('failed');
        expect(failureOf('Error: boom')).toBe('failed');
    });

    it('two Apps that failed the same way in one reply are two notes, and the same App again is one', async () => {
        const turn = newReportTurn('$event-1');
        const other = '6e2d3c4b-2222-4333-8444-a55566667777';
        const sources = {
            apps: new Map([
                ['Blue_Plover_binder_open', { connectionId: CONNECTION }],
                ['Red_Kite_sheet_read', { connectionId: other }],
            ]),
            offered: new Set(['Blue_Plover_binder_open', 'Red_Kite_sheet_read']),
        };
        noteWhatRan(turn, [{ name: 'Blue_Plover_binder_open', result: { success: false, error: 'Something broke' } }], sources);
        noteWhatRan(turn, [{ name: 'Red_Kite_sheet_read', result: { success: false, error: 'Something broke' } }], sources);
        const ctx = context({ turn });
        ctx.admin.sendBrickReport.mockResolvedValueOnce(kept({ id: 'note-a' })).mockResolvedValueOnce(kept({ id: 'note-b' }));
        await runReportTool({ ...args, area: 'apps', step: 'Blue_Plover_binder_open' }, ctx);
        expect(await runReportTool({ ...args, area: 'apps', step: 'Red_Kite_sheet_read' }, ctx)).toMatchObject({ sent: true, title: expect.any(String) });
        expect(sentOf(ctx, 1).ref).not.toBe(sentOf(ctx, 0).ref);
        expect(sentOf(ctx, 1)).toMatchObject({ operation: 'app', appConnectionId: other });
        expect(await runReportTool({ ...args, area: 'apps', step: 'Blue_Plover_binder_open' }, ctx)).toMatchObject({ note: expect.stringContaining('Already sent') });
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(2);
    });

    it('a later go at the same work counts as tried again, on the failed step it is about', async () => {
        const sources = { apps: new Map(), offered: new Set(['read_page']) };
        const page = { url: 'https://example.test/a' };
        const turn = newReportTurn('$event-1');
        noteWhatRan(turn, [{ name: 'read_page', args: page, result: { error: 'The page did not open' } }], sources);
        noteWhatRan(turn, [{ name: 'read_page', args: page, result: { text: 'the page' } }], sources);
        const ctx = context({ turn, context: { ownKey: false } });
        await runReportTool({ ...args, step: 'read_page' }, ctx);
        expect(sentOf(ctx)).toMatchObject({ retried: true, context: { run: { workedLater: true } } });
    });

    it('the same ask on another connection of an App is not that job done', async () => {
        const [one, two] = [randomUUID(), randomUUID()];
        const sources = { apps: new Map([['sheet_add', { connectionId: one }]]), offered: new Set<string>() };
        const row = { row: 'kites' };
        const turn = newReportTurn('$event-1', 'brick|dm|connections');
        noteWhatRan(turn, [{ name: 'sheet_add', args: row, result: { success: false, error: 'No' }, ranOn: one }], sources);
        noteWhatRan(turn, [{ name: 'sheet_add', args: row, result: { success: true }, ranOn: two }], sources);
        const ctx = context({ turn, context: { ownKey: false } });
        await runReportTool({ ...args, area: 'apps', step: 'sheet_add' }, ctx);
        expect(sentOf(ctx)).toMatchObject({ appConnectionId: one, retried: false });
        expect((sentOf(ctx).context as { run?: { workedLater?: boolean } } | undefined)?.run?.workedLater).toBeUndefined();
        // And it is still remembered for a note a reply later
        const later = context({ turn: newReportTurn('$later', 'brick|dm|connections') });
        await runReportTool({ kind: 'problem', area: 'apps', effect: 'stopped' }, later);
        expect(sentOf(later)).toMatchObject({ operation: 'app', appConnectionId: one });
    });

    it('tried again only when the same work failed earlier in the reply, not when the tool ran on different things', async () => {
        const sources = { apps: new Map(), offered: new Set(['read_page']) };
        const twoPages = newReportTurn('$event-1');
        noteWhatRan(twoPages, [{ name: 'read_page', result: { text: 'first page' } }], sources);
        noteWhatRan(twoPages, [{ name: 'read_page', result: { error: 'The page did not open' } }], sources);
        const once = context({ turn: twoPages });
        await runReportTool(args, once);
        expect(sentOf(once)).toMatchObject({ operation: 'read_page', failure: 'failed', retried: false });
        const failedTwice = newReportTurn('$event-1');
        const page = { url: 'https://example.test/a' };
        noteWhatRan(failedTwice, [{ name: 'read_page', args: page, result: { error: 'The page did not open' } }], sources);
        noteWhatRan(failedTwice, [{ name: 'read_page', args: page, result: { error: 'The page did not open' } }], sources);
        const again = context({ turn: failedTwice });
        await runReportTool(args, again);
        expect(sentOf(again)).toMatchObject({ retried: true });
    });

    it('a problem with no step named is about the last step that failed, not a later one that only came back empty', async () => {
        const turn = newReportTurn('$event-1');
        const sources = { apps: new Map(), offered: new Set(['read_page', 'list_files']) };
        noteWhatRan(turn, [{ name: 'read_page', result: { error: 'Request timed out' } }], sources);
        noteWhatRan(turn, [{ name: 'list_files', result: [] }], sources);
        const ctx = context({ turn });
        await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped' }, ctx);
        expect(sentOf(ctx)).toMatchObject({ operation: 'read_page', failure: 'timed_out' });
        // With nothing that failed, an empty answer is still what it is about
        const emptyOnly = newReportTurn('$event-1');
        noteWhatRan(emptyOnly, [{ name: 'list_files', result: [] }], sources);
        const quiet = context({ turn: emptyOnly });
        await runReportTool({ kind: 'problem', area: 'pages', effect: 'stopped' }, quiet);
        expect(sentOf(quiet)).toMatchObject({ operation: 'list_files', failure: 'no_result' });
    });

    it('a computer problem with no step named never borrows an App that failed in the same reply', async () => {
        const sources = { apps: new Map([['Blue_Plover_binder_open', { connectionId: CONNECTION }]]), offered: new Set(['use_computer', 'Blue_Plover_binder_open']) };
        const turn = newReportTurn('$event-1');
        noteWhatRan(turn, [{ name: 'Blue_Plover_binder_open', result: { success: false, error: 'Not found' } }], sources);
        const ctx = context({ turn });
        await runReportTool({ kind: 'problem', area: 'computer', effect: 'stopped' }, ctx);
        expect(sentOf(ctx)).toMatchObject({ area: 'computer', operation: 'none', failure: 'failed' });
        expect(sentOf(ctx)).not.toHaveProperty('appConnectionId');
        // The computer's own failed step is still what it is about, even with an App failing after it
        const both = newReportTurn('$event-2');
        noteWhatRan(both, [{ name: 'use_computer', result: { started: false, reason: 'expired' } }], sources);
        noteWhatRan(both, [{ name: 'Blue_Plover_binder_open', result: { success: false, error: 'Not found' } }], sources);
        const own = context({ turn: both });
        await runReportTool({ kind: 'problem', area: 'computer', effect: 'stopped' }, own);
        expect(sentOf(own)).toMatchObject({ operation: 'use_computer', code: 'start_expired' });
    });

    it('the same note again in this reply with words gets the words: the same receipt, nothing new kept, words shown with Send', async () => {
        const ctx = context();
        await runReportTool(args, ctx);
        ctx.admin.sendBrickReport.mockResolvedValueOnce(kept({ again: true, wordsPreview: 'The page stays blank' }));
        const result = await runReportTool({ ...args, words: 'The page stays blank' }, ctx);
        expect(result).toMatchObject({ sent: true, note: expect.stringContaining('press Send') });
        expect(sentOf(ctx, 1)).toMatchObject({ ref: sentOf(ctx, 0).ref, draftWords: 'The page stays blank' });
        expect(ctx.notes).toEqual([expect.objectContaining({ id: 'note-1', wordsDraft: 'The page stays blank' })]);
        // Once it has words, the same note again is only "already sent"
        expect(await runReportTool({ ...args, words: 'Something else' }, ctx)).toMatchObject({ note: expect.stringContaining('Already sent') });
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(2);
    });

    it('words for a note sent beside them wait for it, then go with the same reference', async () => {
        const ctx = context();
        let release: () => void = () => undefined;
        ctx.admin.sendBrickReport.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve(kept()))));
        ctx.admin.sendBrickReport.mockResolvedValueOnce(kept({ again: true, wordsPreview: 'It never loads' }));
        const first = runReportTool(args, ctx);
        const withWords = runReportTool({ ...args, words: 'It never loads' }, ctx);
        release();
        expect(await first).toMatchObject({ sent: true });
        expect(await withWords).toMatchObject({ sent: true, note: expect.stringContaining('press Send') });
        expect(ctx.notes).toEqual([expect.objectContaining({ wordsDraft: 'It never loads' })]);
    });

    it('words that could not be added never make a second note, and the Brick is told', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const ctx = context();
        await runReportTool(args, ctx);
        ctx.admin.sendBrickReport.mockRejectedValue(new Error('down'));
        expect(await runReportTool({ ...args, words: 'The page stays blank' }, ctx)).toMatchObject({ sent: true, note: expect.stringContaining('could not be added') });
        expect(ctx.notes).toHaveLength(1);
        expect(ctx.notes?.[0]).not.toHaveProperty('wordsDraft');
    });

    it('the person\'s words go only as a draft: Orbit answers them cleaned, and the chat shows them with Send', async () => {
        const ctx = context({ admin: { sendBrickReport: vi.fn(async () => kept({ wordsPreview: 'The share button does nothing' })) } as never });
        const result = await runReportTool({ ...args, words: 'The share button does nothing, call me on +965 5555 1234' }, ctx);
        expect(sentOf(ctx).draftWords).toBe('The share button does nothing, call me on +965 5555 1234');
        expect(result).toMatchObject({ sent: true, note: expect.stringContaining('press Send') });
        expect(ctx.notes).toEqual([expect.objectContaining({ wordsDraft: 'The share button does nothing' })]);
        // Without words asked for, none go
        const plain = context();
        await runReportTool(args, plain);
        expect(sentOf(plain)).not.toHaveProperty('draftWords');
    });

    it('the same note carries the same reference: from the chat\'s message and what it is about, not when it is sent', async () => {
        const first = context();
        const again = context();
        await runReportTool(args, first);
        await runReportTool(args, again);
        expect(sentOf(again).ref).toBe(sentOf(first).ref);
        const otherMessage = context({ turn: ranTurn('$event-2') });
        await runReportTool(args, otherMessage);
        expect(sentOf(otherMessage).ref).not.toBe(sentOf(first).ref);
        const otherKind = context();
        await runReportTool({ ...args, kind: 'friction', step: undefined }, otherKind);
        expect(sentOf(otherKind).ref).not.toBe(sentOf(first).ref);
    });

    it('asks Orbit once more with the same reference when the answer is lost, and says "could not confirm" if it never comes', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const lostOnce = context();
        lostOnce.admin.sendBrickReport.mockRejectedValueOnce(new Error('socket hang up'));
        expect(await runReportTool(args, lostOnce)).toMatchObject({ sent: true });
        expect(lostOnce.admin.sendBrickReport).toHaveBeenCalledTimes(2);
        expect(sentOf(lostOnce, 1).ref).toBe(sentOf(lostOnce, 0).ref);

        const lost = context();
        lost.admin.sendBrickReport.mockRejectedValue(new Error('socket hang up'));
        const result = await runReportTool(args, lost);
        expect(result).toMatchObject({ sent: false, uncertain: true });
        expect(String(result.note)).toContain('never say it was sent');
        // No "Sent" line and no number; the line under the answer says it could not be confirmed, once
        expect(lost.notes).toEqual([{ kind: 'report_unconfirmed' }]);
    });

    it('sends one note per problem and at most two in a reply', async () => {
        const ctx = context();
        await runReportTool(args, ctx);
        expect(await runReportTool(args, ctx)).toMatchObject({ sent: true, note: expect.stringContaining('Already sent') });
        ctx.admin.sendBrickReport.mockResolvedValueOnce(kept({ id: 'note-2' }));
        await runReportTool({ kind: 'idea', area: 'chat', effect: 'idea' }, ctx);
        expect(await runReportTool({ kind: 'cant_do', area: 'voice', effect: 'stopped' }, ctx)).toMatchObject({ sent: false, note: expect.stringContaining('Enough notes') });
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(2);
    });

    it('counts a note being sent beside it: calls of one round never pass the limit or send one note twice', async () => {
        const ctx = context();
        let release: () => void = () => undefined;
        ctx.admin.sendBrickReport.mockImplementation(() => new Promise((resolve) => (release = () => resolve(kept()))));
        const first = runReportTool(args, ctx);
        const twin = runReportTool(args, ctx);
        release();
        expect(await first).toMatchObject({ sent: true });
        expect(await twin).toMatchObject({ sent: true, note: expect.stringContaining('Already sent') });
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(1);
    });

    it('a call beside one whose answer never came says "could not confirm" too, never sent', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const ctx = context();
        let fail: () => void = () => undefined;
        ctx.admin.sendBrickReport.mockImplementation(() => new Promise((_, reject) => (fail = () => reject(new Error('down')))));
        const first = runReportTool(args, ctx);
        const twin = runReportTool(args, ctx);
        fail();
        await new Promise((resolve) => setTimeout(resolve, 0));
        fail();
        expect(await first).toMatchObject({ sent: false, uncertain: true });
        expect(await twin).toMatchObject({ sent: false, uncertain: true });
    });

    it('a call beside one that Orbit refused or found taken back is told the same, never "already sent"', async () => {
        for (const [answer, says] of [
            [kept({ again: true, takenBack: true }), 'took this note back'],
            [{ sent: false, reason: 'limit' }, 'enough notes today'],
        ] as const) {
            const ctx = context();
            let release: () => void = () => undefined;
            ctx.admin.sendBrickReport.mockImplementation(() => new Promise((resolve) => (release = () => resolve(answer))));
            const first = runReportTool(args, ctx);
            const twin = runReportTool(args, ctx);
            release();
            expect(await first).toMatchObject({ sent: false, note: expect.stringContaining(says) });
            expect(await twin).toMatchObject({ sent: false, note: expect.stringContaining(says) });
            expect(ctx.notes).toEqual([]);
        }
    });

    it('never says it was sent when Orbit said no, or the note was taken back', async () => {
        const limit = context({ admin: { sendBrickReport: vi.fn(async () => ({ sent: false, reason: 'limit' })) } as never });
        expect(await runReportTool(args, limit)).toMatchObject({ sent: false, note: expect.stringContaining('Do not say it was sent') });
        const brick = context({ admin: { sendBrickReport: vi.fn(async () => ({ sent: false, reason: 'unknown_brick' })) } as never });
        expect(await runReportTool(args, brick)).toMatchObject({ sent: false });
        const taken = context({ admin: { sendBrickReport: vi.fn(async () => kept({ again: true, takenBack: true })) } as never });
        expect(await runReportTool(args, taken)).toMatchObject({ sent: false, note: expect.stringContaining('took this note back') });
        expect(taken.notes).toEqual([]);
        expect(await runReportTool({ area: 'pages' }, context())).toMatchObject({ sent: false, error: expect.any(String) });
    });

    it('a reply with no words of its own says what it sent', () => {
        const one = { kind: 'report', title: 'Failed: read_page' } as ReportSentNote;
        expect(reportSentText([one])).toBe('Sent to the Universe team: Failed: read_page.');
    });
});

describe('What the bot server asks Orbit', () => {
    const tokenBefore = process.env.BOT_SERVICE_TOKEN;
    beforeEach(() => {
        request.mockReset();
        process.env.BOT_SERVICE_TOKEN = 'service-token';
    });
    afterAll(() => {
        if (tokenBefore === undefined) delete process.env.BOT_SERVICE_TOKEN;
        else process.env.BOT_SERVICE_TOKEN = tokenBefore;
    });

    it('sends the note with its own token and reads the note as Orbit kept it, with its draft words cleaned', async () => {
        request.mockResolvedValue({
            status: 200,
            data: { sent: true, id: 'n1', takeBackKey: 'k1', again: true, wordsPreview: 'Links fail', note: { title: 'Failed: read_page', operation: 'read_page', retried: true } },
        });
        const service = new AdminApiService('http://orbit.test', 'admin-token');
        const send = { botId: BRICK, ref: 'a'.repeat(64), kind: 'problem' as const, area: 'pages' as const, operation: 'read_page', failure: 'failed' as const, retried: true, effect: 'stopped' as const, draftWords: 'Links fail for x@y.com' };
        expect(await service.sendBrickReport(send)).toEqual({
            sent: true,
            id: 'n1',
            takeBackKey: 'k1',
            again: true,
            wordsPreview: 'Links fail',
            note: { kind: 'problem', area: 'pages', effect: 'stopped', title: 'Failed: read_page', operation: 'read_page', failure: 'failed', retried: true },
        });
        expect(request).toHaveBeenCalledWith(
            expect.objectContaining({ method: 'post', url: expect.stringContaining('api/bricks/reports'), data: send, headers: expect.objectContaining({ Authorization: 'Bearer service-token' }) })
        );
        request.mockResolvedValue({ status: 200, data: { sent: false, reason: 'limit' } });
        expect(await service.sendBrickReport(send)).toEqual({ sent: false, reason: 'limit' });
        // An answer it does not know may be a note Orbit kept: it throws, and asked again with the same reference Orbit answers its receipt
        request.mockResolvedValue({ status: 200, data: { ok: true } });
        await expect(service.sendBrickReport(send)).rejects.toThrow();
    });

    it('a request Orbit turned down is "not sent", never asked again; one that may have been kept is asked again', async () => {
        const service = new AdminApiService('http://orbit.test', 'admin-token');
        const send = { botId: BRICK, ref: 'a'.repeat(64), kind: 'problem' as const, area: 'pages' as const, operation: 'read_page', failure: 'failed' as const, retried: false, effect: 'stopped' as const };
        for (const status of [400, 401, 403, 404]) {
            request.mockRejectedValueOnce({ isAxiosError: true, response: { status } });
            expect(await service.sendBrickReport(send)).toEqual({ sent: false, reason: 'refused' });
        }
        for (const status of [408, 429, 500, 502]) {
            request.mockRejectedValueOnce({ isAxiosError: true, response: { status } });
            await expect(service.sendBrickReport(send)).rejects.toBeTruthy();
        }
        request.mockRejectedValueOnce({ isAxiosError: true, code: 'ECONNABORTED' });
        await expect(service.sendBrickReport(send)).rejects.toBeTruthy();
        // The Brick is told it did not go, and is not asked to say "could not confirm"
        const ctx = context();
        ctx.admin.sendBrickReport.mockResolvedValue({ sent: false, reason: 'refused' });
        expect(await runReportTool(args, ctx)).toMatchObject({ sent: false, note: expect.stringContaining('could not be sent') });
        expect(ctx.admin.sendBrickReport).toHaveBeenCalledTimes(1);
    });

    it('tells Orbit the receipts went out, with its own token', async () => {
        request.mockResolvedValue({ status: 200, data: { confirmed: 2 } });
        const service = new AdminApiService('http://orbit.test', 'admin-token');
        expect(await service.confirmBrickReports(BRICK, ['n1', 'n2'])).toBe(2);
        expect(request).toHaveBeenCalledWith(
            expect.objectContaining({ method: 'post', url: expect.stringContaining('api/bricks/reports/delivered'), data: { botId: BRICK, ids: ['n1', 'n2'] }, headers: expect.objectContaining({ Authorization: 'Bearer service-token' }) })
        );
    });
});

function makeClient(): any {
    return {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async (): Promise<string | null> => 'Brick'),
        joinRoom: vi.fn(async () => undefined),
        leaveRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => '$evt'),
        sendMessage: vi.fn(async () => '$evt'),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [ALICE, BRICK_USER]),
        sendEvent: vi.fn(async () => '$pictures'),
        getRecentMessages: vi.fn(async (): Promise<MatrixEvent[]> => []),
    };
}

function makeBridge() {
    const rooms = new Map<string, string>();
    const roomsOf = new Map<string, string>();
    const client = makeClient();
    const deps: any = {
        getBotConfig: vi.fn(async () => ({ botId: BRICK, name: 'Brick', enabled: true, aiProviderRef: 'universe-ai', roomUrl: '', brick: { ownerId: 'user-alice', isDefault: true } })),
        checkAccess: vi.fn(async (): Promise<any> => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
        reply: vi.fn(async (): Promise<any> => ({ text: 'Hello Alice!', media: [] })),
        rooms: {
            rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
            getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
            forgetDmRoom: vi.fn(async (r: string) => void rooms.delete(r)),
            rememberDmRoomOf: vi.fn(async (b: string, u: string, r: string) => void roomsOf.set(`${b}|${u}`, r)),
            getDmRoomOf: vi.fn(async (b: string, u: string) => roomsOf.get(`${b}|${u}`) ?? null),
            forgetDmRoomOf: vi.fn(async (b: string, u: string) => void roomsOf.delete(`${b}|${u}`)),
        },
    };
    return { client, deps, bridge: new MatrixDmBridge({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as', hsToken: 'hs' }, client as never, deps) };
}

const invite = (): MatrixEvent => ({
    type: 'm.room.member', room_id: ROOM, sender: ALICE, event_id: `$i${Math.random()}`, state_key: BRICK_USER, content: { membership: 'invite', is_direct: true },
});
const message = (body: string): MatrixEvent => ({
    type: 'm.room.message', room_id: ROOM, sender: ALICE, event_id: `$m${Math.random()}`, content: { msgtype: 'm.text', body },
});

describe('A note in a Brick\'s direct message', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });
    const note: BrickNote = { kind: 'report', id: 'note-1', key: 'key-1', ref: 'r'.repeat(64), noteKind: 'problem', area: 'pages', title: 'Failed: read_page', failure: 'failed', retried: false, wordsDraft: 'Links inside pages do not open', sentAt: 1764150000000 };
    // The reference stays on the bot server; the chat gets the note as kept and the draft words to send
    const field = [{ id: 'note-1', key: 'key-1', kind: 'problem', area: 'pages', title: 'Failed: read_page', failure: 'failed', retried: false, wordsDraft: 'Links inside pages do not open', sentAt: 1764150000000 }];

    it('rides on the words of the answer, in the same event', async () => {
        const { bridge, client, deps } = makeBridge();
        deps.reply.mockResolvedValue({ text: 'Sent to the Universe team: Failed: read_page.', media: [], bricks: [note] });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Draft an issue about what is blocking you'));
        expect(client.sendText).not.toHaveBeenCalled();
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(client.sendMessage.mock.calls[0].slice(0, 3)).toEqual([BRICK_USER, ROOM, { msgtype: 'm.text', body: 'Sent to the Universe team: Failed: read_page.', [BRICK_REPORTS_KEY]: field }]);
    });

    it('rides along with Bricks the answer made, on the same event', async () => {
        const { bridge, client, deps } = makeBridge();
        const made: BrickNote = { kind: 'made', id: 'b2', name: 'Recipes', line: null, look: null, made: true };
        deps.reply.mockResolvedValue({ text: 'Done, and I told the team.', media: [], bricks: [made, note] });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Make a recipe Brick'));
        expect(client.sendMessage.mock.calls[0][2]).toMatchObject({ body: 'Done, and I told the team.', [BRICK_REPORTS_KEY]: field });
    });

    it('tells Orbit once that the receipt got out, only after Matrix took the event', async () => {
        const { bridge, client, deps } = makeBridge();
        const reportsDelivered = vi.fn(async () => undefined);
        deps.reply.mockResolvedValue({ text: 'Sent to the Universe team: Failed: read_page.', media: [], bricks: [note], reportsDelivered });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Draft an issue about what is blocking you'));
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(reportsDelivered).toHaveBeenCalledTimes(1);
    });

    it('a receipt that did not get out is never confirmed, so Orbit withdraws the note', async () => {
        const { bridge, client, deps } = makeBridge();
        const reportsDelivered = vi.fn(async () => undefined);
        // Matrix gave no event id: the person was told nothing
        client.sendMessage.mockResolvedValue(undefined);
        deps.reply.mockResolvedValue({ text: 'Sent to the Universe team: Failed: read_page.', media: [], bricks: [note], reportsDelivered });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Draft an issue'));
        expect(reportsDelivered).not.toHaveBeenCalled();
        // A failed reply never carries it either
        const failed = makeBridge();
        const notTold = vi.fn(async () => undefined);
        failed.deps.reply.mockResolvedValue({ text: '', media: [], failed: true, bricks: [note], reportsDelivered: notTold });
        await failed.bridge.onEvent(invite());
        await failed.bridge.onEvent(message('Draft an issue'));
        expect(notTold).not.toHaveBeenCalled();
    });

    it('a third person who joined while the reply was made never gets the note\'s key or draft words, and it is not confirmed', async () => {
        const { bridge, client, deps } = makeBridge();
        const reportsDelivered = vi.fn(async () => undefined);
        const BOB = '@bob:matrix.test';
        deps.reply.mockImplementation(async () => {
            await bridge.onEvent({ type: 'm.room.member', room_id: ROOM, sender: BOB, event_id: '$join-bob', state_key: BOB, content: { membership: 'join' } } as MatrixEvent);
            return { text: 'Sent to the Universe team: Failed: read_page.', media: [], bricks: [note], reportsDelivered };
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Draft an issue'));
        const sent = JSON.stringify([...client.sendMessage.mock.calls, ...client.sendText.mock.calls]);
        expect(sent).not.toContain('key-1');
        expect(sent).not.toContain('Links inside pages do not open');
        expect(reportsDelivered).not.toHaveBeenCalled();
    });

    it('a third person who joined while the pictures of its cards were stored gets no pictures event at all (a chat that is no longer only theirs)', async () => {
        const { bridge, client, deps } = makeBridge();
        const BOB = '@bob:matrix.test';
        const built = buildReplyBlocks([
            { text: 'Here are two lamps. ' },
            { card: { kind: 'shortlist', title: 'Two lamps', items: [{ title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' }, { title: 'Mush Mini', link: 'https://mush.example/mini' }] } },
            { text: 'Sent to the Universe team: Failed: read_page.' },
        ]);
        if (!built.ok) throw new Error('fixture does not build');
        const text = built.reply.body;
        const blocks = built.reply.blocks;
        // The words go first; Bob joins while the first picture is being stored, and the one pictures event that follows must carry nothing of the notes
        client.uploadMedia = vi.fn(async () => {
            await bridge.onEvent({ type: 'm.room.member', room_id: ROOM, sender: BOB, event_id: '$join-bob', state_key: BOB, content: { membership: 'join' } } as MatrixEvent);
            return 'mxc://matrix.test/pic';
        });
        deps.reply.mockResolvedValue({
            text,
            media: [],
            bricks: [note],
            reportsDelivered: vi.fn(async () => undefined),
            cards: { blocks, wanted: [{ segment: 1, item: 0, title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' }] },
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Show me lamps and tell the team'));
        await vi.waitFor(() => expect(client.uploadMedia).toHaveBeenCalled());
        // Bob is in the room now: the chat is no longer theirs alone, so no event goes (the person has the words and the tiles already)
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(client.sendEvent).not.toHaveBeenCalled();
        expect([...client.sendMessage.mock.calls].filter((call) => JSON.stringify(call).includes('m.replace'))).toHaveLength(0);
    });

    it('an answer with no note sends plain words, as before', async () => {
        const { bridge, client, deps } = makeBridge();
        deps.reply.mockResolvedValue({ text: 'Hello!', media: [] });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Hi'));
        expect(client.sendText).toHaveBeenCalledWith(BRICK_USER, ROOM, 'Hello!');
        expect(client.sendMessage).not.toHaveBeenCalled();
    });
});

describe('A reply made from a file review\'s notes', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });
    const BOB = '@bob:matrix.test';
    const NOTES = 'In "Budget.xlsx": the total on the Summary tab is wrong.';

    it('is sent as it is while the person is still alone with the Brick', async () => {
        const { bridge, client, deps } = makeBridge();
        deps.reply.mockResolvedValue({ text: NOTES, media: [], usedReviewNotes: true });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Report so far'));
        expect(JSON.stringify(client.sendText.mock.calls)).toContain('Budget.xlsx');
    });

    it('is never read out where someone joined while the Brick wrote it: one fixed line goes instead', async () => {
        const { bridge, client, deps } = makeBridge();
        deps.reply.mockImplementation(async () => {
            await bridge.onEvent({ type: 'm.room.member', room_id: ROOM, sender: BOB, event_id: '$join-bob', state_key: BOB, content: { membership: 'join' } } as MatrixEvent);
            return { text: NOTES, media: [], usedReviewNotes: true, roomLink: { name: 'Room', url: 'https://example.test/room' } as never };
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Report so far'));
        const sent = JSON.stringify([...client.sendMessage.mock.calls, ...client.sendText.mock.calls]);
        expect(sent).not.toContain('Budget.xlsx');
        expect(sent).not.toContain('example.test/room');
        expect(sent).toContain(SOMEONE_JOINED_REVIEW_LINE);
    });

    const joinBob = (bridge: MatrixDmBridge) => bridge.onEvent({ type: 'm.room.member', room_id: ROOM, sender: BOB, event_id: '$join-bob', state_key: BOB, content: { membership: 'join' } } as MatrixEvent);

    it('keeps nothing of the held-back answer: not its words in the history, not the jobs its lines named, not the button to start a new job; the one line that went is kept instead (CodeRabbit round 9)', async () => {
        const { bridge, client, deps } = makeBridge();
        const keep = vi.fn();
        const keepWarning = vi.fn();
        deps.reply.mockImplementation(async () => {
            await joinBob(bridge);
            return { text: NOTES, media: [], usedReviewNotes: true, keep, keepWarning, newJob: { title: 'Review the budget' } };
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Report so far'));
        expect(keep).not.toHaveBeenCalled();
        expect(keepWarning).toHaveBeenCalledTimes(1);
        expect(keepWarning).toHaveBeenCalledWith(SOMEONE_JOINED_REVIEW_LINE, '$evt');
        const sent = JSON.stringify([...client.sendMessage.mock.calls, ...client.sendText.mock.calls]);
        expect(sent).not.toContain('Review the budget');
    });

    it('stops its cards after the words once someone joins: nothing more is sent into the room (CodeRabbit round 9)', async () => {
        const { bridge, client, deps } = makeBridge();
        const card = { id: 'art-1', version: 1, title: 'Budget findings', kind: 'page', maker: 'Brick' };
        deps.reply.mockResolvedValue({ text: NOTES, media: [], usedReviewNotes: true, artifacts: [card] });
        // Someone joins while the words go
        client.sendText.mockImplementation(async () => {
            await joinBob(bridge);
            return '$words';
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Report so far'));
        expect(JSON.stringify(client.sendMessage.mock.calls)).not.toContain('Budget findings');
    });

    it('sends its cards when the person is still alone with the Brick (CodeRabbit round 9)', async () => {
        const { bridge, client, deps } = makeBridge();
        const card = { id: 'art-1', version: 1, title: 'Budget findings', kind: 'page', maker: 'Brick' };
        deps.reply.mockResolvedValue({ text: NOTES, media: [], usedReviewNotes: true, artifacts: [card] });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Report so far'));
        expect(JSON.stringify(client.sendMessage.mock.calls)).toContain('Budget findings');
    });

    it('a reply that did not use review notes is not changed by someone joining', async () => {
        const { bridge, client, deps } = makeBridge();
        deps.reply.mockImplementation(async () => {
            await bridge.onEvent({ type: 'm.room.member', room_id: ROOM, sender: BOB, event_id: '$join-bob', state_key: BOB, content: { membership: 'join' } } as MatrixEvent);
            return { text: 'Hello!', media: [] };
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('Hi'));
        expect(JSON.stringify([...client.sendMessage.mock.calls, ...client.sendText.mock.calls])).toContain('Hello!');
    });
});

it('a fix by a setting names no version', () => {
    expect(fixNoticeWords({ lang: 'en', title: { en: 'Opening a file', ar: 'فتح ملف' } })).toBe('A problem you reported is fixed.');
    expect(fixNoticeWords({ idea: true })).toBe('Your suggestion is now available.\nأصبح اقتراحك متاحًا.');
});
