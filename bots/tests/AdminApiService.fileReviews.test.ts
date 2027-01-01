import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { NOTE_MAX } from '../ai/FileReviewTypes';
import { AdminApiService } from '../server/AdminApiService';

vi.mock('axios', () => ({ default: { request: vi.fn() } }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

const request = axios.request as unknown as ReturnType<typeof vi.fn>;

describe('the calls about a long review say they come from the person’s direct chat', () => {
    let service: AdminApiService;
    beforeEach(() => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'bot-token');
        service = new AdminApiService('http://orbit.test', 'admin-token');
        request.mockReset();
        request.mockResolvedValue({ status: 409, data: { ok: false, reason: 'not_owner' } });
    });
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('begin, keep a note and end carry origin dm with the chat, and read asks with origin=dm', async () => {
        await service.beginFileReview('bot 1', 'uuid-sara', 'f12', 'Review', [{ name: 'a.docx' }], '!dm:x');
        expect(request.mock.calls[0][0]).toMatchObject({ method: 'post', url: 'http://orbit.test/api/bots/bot%201/file-reviews', data: { userId: 'uuid-sara', origin: { kind: 'dm', ref: '!dm:x' }, file: 'f12' } });
        await service.keepReviewItem('bot 1', 'uuid-sara', 'rev-1', { name: 'a.docx', state: 'reviewed' }, '!dm:x');
        expect(request.mock.calls[1][0]).toMatchObject({ data: { origin: { kind: 'dm', ref: '!dm:x' }, action: 'item' } });
        await service.endFileReview('bot 1', 'uuid-sara', 'rev-1', undefined, '!dm:x');
        expect(request.mock.calls[2][0]).toMatchObject({ data: { origin: { kind: 'dm', ref: '!dm:x' }, action: 'end' } });
        await service.readFileReview('bot 1', 'uuid-sara', 'f12');
        expect(request.mock.calls[3][0]).toMatchObject({ method: 'get', params: { userId: 'uuid-sara', origin: 'dm', file: 'f12' } });
    });

    it.each([undefined, 'Summary'])('keeps the findings on an older Orbit, with note %s', async (note) => {
        const problems = [{ text: 'Signature missing', page: 2 }, { text: 'Totals differ', tab: 3 }, { text: 'Missing date' }];
        request.mockResolvedValueOnce({ status: 400, data: { error: 'unknown field' } });
        await service.keepReviewItem('b1', 'user', 'rev', { name: 'a.pdf', state: 'reviewed', findings: 3, note, problems }, '!dm:x');
        expect(request).toHaveBeenCalledTimes(2);
        expect(request.mock.calls[0][0].data).toMatchObject({ note, problems });
        expect(request.mock.calls[1][0].data).toMatchObject({
            findings: 3, problems: undefined,
            note: (note ? note + '\n' : '') + 'p. 2: Signature missing\ntab 3: Totals differ\nMissing date',
        });
    });

    it('reports the refusal if an older Orbit cannot keep both the note and the findings', async () => {
        request.mockResolvedValueOnce({ status: 400, data: { ok: false, reason: 'bad_input' } });
        const answer = await service.keepReviewItem('b1', 'user', 'rev', {
            name: 'a.pdf', state: 'reviewed', findings: 1, note: 'a'.repeat(NOTE_MAX), problems: [{ text: 'Missing date' }],
        }, '!dm:x');
        expect(answer).toEqual({ ok: false, reason: 'bad_input' });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('leaves ordinary refusals alone even when there are findings', async () => {
        const answer = await service.keepReviewItem('b1', 'user', 'rev', {
            name: 'a.pdf', state: 'reviewed', findings: 1, problems: [{ text: 'Missing date' }],
        }, '!dm:x');
        expect(answer).toEqual({ ok: false, reason: 'not_owner' });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('reads a refusal as a refusal, never as a review', async () => {
        expect(await service.readFileReview('bot 1', 'uuid-sara', 'f12')).toEqual({ ok: false, reason: 'not_owner' });
    });
});
