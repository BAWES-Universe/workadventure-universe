import { describe, expect, it, vi } from 'vitest';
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
