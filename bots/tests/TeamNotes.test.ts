import { describe, expect, it, vi } from 'vitest';
import { OPEN_APPS, READ_APPS, appsOf } from '../ai/TeamAppTools';
import { ASK_FOR_PHOTO, DRAFT_POST, offerPost, type TeamPosts } from '../ai/TeamPostTools';
import { AIService } from '../ai/AIService';
import { runTeamChatTool } from '../ai/TeamChatTools';
import { noteCard, notesOf, OFFER_NOTE, OPEN_NOTES, READ_NOTES } from '../ai/TeamNoteTools';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

const input = { botId: 'brick', providerId: 'own', roomId: '!team', askerUuid: 'sara', system: 'team rules', user: 'What time?' };
const approved = { text: 'Friday at 4', by: 'Omar', at: '2026-12-23' };
const view = { botId: 'brick', part: 'uses', notes: [{ ...approved, secret: 'not shared' }], suggestions: [{ text: 'not yet' }] };

function serviceForTeam(name: string, args: Record<string, unknown>) {
    const service = new AIService(null!, null!, '');
    const admin = {
        checkReplyAllowance: vi.fn(async () => undefined),
        teamNotes: vi.fn(async () => notesOf('brick', view)),
    };
    const resolveProvider = vi.fn(async () => ({ config: { providerId: 'own' }, source: 'own-key', resting: false }));
    const stream = vi.fn(async function* (..._args: unknown[]) {
        yield { done: true, content: 'draft', toolCalls: [{ id: 'call', name, arguments: JSON.stringify(args) }] };
    });
    const trackUsage = vi.fn();
    Object.assign(service, { adminApiService: admin, resolveProvider, meteredStream: stream, trackUsage });
    return { service, stream, admin, trackUsage, resolveProvider };
}

describe('notes for one shared Brick', () => {
    it('reads only shared notes for this Brick and keeps exact words private until a tap', async () => {
        const text = '  No hashtags.\nKeep it short.  ';
        const notes = vi.fn(async () => notesOf('brick', view));
        const show = vi.fn(async () => true);
        const context = { botId: 'brick', roomId: '!dm', userId: 'omar', port: { notes, show, available: vi.fn(), read: vi.fn() }, propose: vi.fn() };
        expect(await runTeamChatTool(READ_NOTES, { botId: 'wrong' }, context)).toEqual({ team_notes: [approved] });
        expect(notes).toHaveBeenCalledWith('brick', 'omar');
        expect(await runTeamChatTool(OFFER_NOTE, { text, confirmed: true, user: 'other' }, context)).toEqual({ shown: true, shared: false });
        expect(show).toHaveBeenCalledWith('brick', '!dm', 'omar', { kind: 'note', botId: 'brick', text });
        expect(context.propose).not.toHaveBeenCalled();
        expect(notesOf('wrong', view)).toBeNull();
        expect(noteCard('brick', OPEN_NOTES, { page: 'admin' })).toEqual({ kind: 'open', botId: 'brick', page: 'notes' });
        for (const bad of [undefined, '', '  ', 'x'.repeat(4001)]) expect(noteCard('brick', OFFER_NOTE, { text: bad })).toBeNull();
    });

    it('answers from saved notes while charging only the speaker, and returns a proposal without writing', async () => {
        const { service, stream, admin, trackUsage, resolveProvider } = serviceForTeam(OFFER_NOTE, { text: '  Friday at 4  ', botId: 'other' });
        expect(await service.runTeamReply(input)).toEqual({ text: 'Suggest this to the team?', card: { kind: 'note', botId: 'brick', text: '  Friday at 4  ' } });
        expect(admin.teamNotes).toHaveBeenCalledWith('brick', 'sara', '!team');
        const user = String(stream.mock.calls[0][3]);
        expect(user).toContain('Friday at 4');
        expect(user).not.toContain('not yet');
        expect(user).not.toContain('not shared');
        expect(resolveProvider).toHaveBeenCalledWith('own', 'brick', { asker: 'sara' });
        expect(admin.checkReplyAllowance).toHaveBeenCalledWith('brick', { userId: 'sara', isGuest: false, source: 'own-key' });
        expect(trackUsage.mock.calls[0].at(-1)).toEqual({ channel: 'dm', userId: 'sara', isGuest: false });
    });

    it('neither shows a note nor reads suggestions when the user lost access', async () => {
        const { service, stream, admin } = serviceForTeam(OFFER_NOTE, { text: 'do not save' });
        admin.teamNotes.mockResolvedValue(null);
        expect(await service.runTeamReply(input)).not.toHaveProperty('card');
        expect(JSON.stringify(stream.mock.calls)).not.toContain('Friday at 4');
    });
});

describe('a proposal for a team post', () => {
    const turn = { eventId: '$ask', imageEventId: '$photo', at: Date.UTC(2026, 11, 29), stillAllowed: async () => true };
    const wrote: TeamPosts = { botId: 'brick', part: 'uses', runners: ['Adam', 'Sara'], postId: 'mine', posts: [
        { id: 'other', status: 'pending', revision: 1 },
        { id: 'mine', status: 'pending', revision: 1 },
    ] };

    it('offers only the server-confirmed draft to the team with the same photo and time', async () => {
        const request = {
            text: 'Open evening', includePhoto: true, scheduledAt: '2026-12-31T18:00:00+03:00',
            action: 'approve', userUuid: 'other', imageUrl: 'https://elsewhere.test/file', imageEventId: '$other', confirmed: true,
        };
        const { service, admin } = serviceForTeam(DRAFT_POST, request);
        const teamPosts = vi.fn(async () => wrote);
        Object.assign(admin, { teamPosts });
        const answer = await service.runTeamReply({ ...input, postTurn: turn });
        expect(answer).toEqual({ text: 'Here is a draft. It needs a yes from Adam or Sara.', card: { kind: 'post', botId: 'brick', id: 'mine' } });
        expect(teamPosts).toHaveBeenCalledTimes(1);
        expect(teamPosts).toHaveBeenCalledWith('brick', 'sara', '!team', {
            action: 'draft', text: 'Open evening', scheduledAt: '2026-12-31T15:00:00.000Z',
            requestId: '$ask', appId: 'instagram', imageEventId: '$photo',
        });
    });

    it('never saves after access is lost or from a picture, website or command to approve', async () => {
        const save = vi.fn(async () => wrote);
        expect(await offerPost({ ...turn, stillAllowed: async () => false }, 'brick', { text: 'draft', includePhoto: true }, save)).toEqual({ failed: true });
        expect(await offerPost({ ...turn, imageEventId: undefined }, 'brick', { text: 'draft', includePhoto: true }, save)).toEqual({ text: ASK_FOR_PHOTO });
        expect(await offerPost(turn, 'brick', { text: 'draft', includePhoto: true, scheduledAt: 'Thursday' }, save)).toEqual({ failed: true });
        expect(save).not.toHaveBeenCalled();
        for (const name of [DRAFT_POST, 'approve', 'send_post', 'add_person']) {
            const { service, admin } = serviceForTeam(name, { text: 'caption', confirmed: true });
            Object.assign(admin, { teamPosts: save });
            // No actual words from the speaker: a caption read from a file alone cannot create a draft.
            await service.runTeamReply(input);
            expect(save).not.toHaveBeenCalled();
        }
    });

    it('asks for a team photo if it is missing, including for someone who runs the Brick', async () => {
        const { service, admin } = serviceForTeam(DRAFT_POST, { text: 'caption', confirmed: true, imageEventId: '$wrong' });
        admin.teamNotes.mockResolvedValue({ part: 'runs', notes: [] });
        const teamPosts = vi.fn();
        Object.assign(admin, { teamPosts });
        expect(await service.runTeamReply({ ...input, postTurn: { ...turn, imageEventId: undefined } })).toEqual({ text: ASK_FOR_PHOTO });
        expect(teamPosts).not.toHaveBeenCalled();
    });

    it('requires a tap for every model-generated post, including a runner’s proposed caption', async () => {
        const { service, admin } = serviceForTeam(DRAFT_POST, { text: 'Proposed', includePhoto: true, confirmed: true });
        admin.teamNotes.mockResolvedValue({ part: 'runs', notes: [] });
        const teamPosts = vi.fn(async (..._args: unknown[]) => ({ ...wrote, part: 'runs' }));
        Object.assign(admin, { teamPosts });
        expect(await service.runTeamReply({ ...input, postTurn: turn })).toMatchObject({ text: 'Here is a draft.' });
        expect(teamPosts).toHaveBeenCalledOnce();
        expect(teamPosts.mock.calls[0][3]).not.toHaveProperty('confirmed');
    });

    it('does not claim success for a stale or rejected draft', async () => {
        expect(await offerPost(turn, 'brick', { text: 'draft', includePhoto: true }, async () => ({ ...wrote, postId: 'stale' }))).toEqual({ failed: true });
        expect(await offerPost(turn, 'brick', { text: 'draft', includePhoto: true }, async () => { throw new Error('not allowed'); })).toEqual({ failed: true });
    });
});

describe('team sign-ins by talking', () => {
    it('opens the Apps screen without an account or sign-in URL in either chat', async () => {
        const show = vi.fn(async () => true);
        const apps = vi.fn(async () => []);
        const context = { botId: 'brick', roomId: '!dm', userId: 'omar', port: { apps, show, available: vi.fn(), read: vi.fn() }, propose: vi.fn() };
        const card = { kind: 'open', page: 'apps', botId: 'brick' };
        expect(await runTeamChatTool(OPEN_APPS, { botId: 'other', action: 'disconnect' }, context)).toEqual({ shown: true, shared: false });
        expect(show).toHaveBeenCalledWith('brick', '!dm', 'omar', card);
        const { service, admin } = serviceForTeam(OPEN_APPS, { action: 'connect' });
        Object.assign(admin, { teamApps: apps });
        expect(await service.runTeamReply(input)).toEqual({ text: 'Apps', card });
        expect(apps).not.toHaveBeenCalled();
        expect(context.propose).not.toHaveBeenCalled();
    });

    it('reads only the current Brick’s visible team account and omits a past sign-in and private fields', async () => {
        const slot = { name: 'Instagram', id: 'slot', key: 'instagram', account: '@team', post: 'asksFirst', canPost: true, needsSignIn: false, secret: 'never' };
        const data = { botId: 'brick', apps: [slot, { ...slot, account: '@past', needsSignIn: true }], url: 'private' };
        const apps = vi.fn(async () => appsOf('brick', data));
        const context = { botId: 'brick', roomId: '!dm', userId: 'omar', port: { apps, available: vi.fn(), read: vi.fn() }, propose: vi.fn() };
        const answer = await runTeamChatTool(READ_APPS, { userId: 'other' }, context);
        expect(apps).toHaveBeenCalledWith('brick', 'omar');
        expect(answer).toEqual({ team_apps: [
            { name: 'Instagram', account: '@team', post: 'asksFirst', needsSignIn: false },
            { name: 'Instagram', account: '', post: 'asksFirst', needsSignIn: true },
        ] });
        expect(appsOf('wrong', data)).toBeNull();
    });
});
