/**
 * Asking Orbit what a GitHub change would do to workflows (consensus 9 Dec 2026): the check message, Orbit's answer read strictly, and
 * anything else is "can't say" (the gate then lets nothing through).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...args: unknown[]) => post(...args) } }));

import { checkGitHubWorkflows, readWorkflowCheck, WORKFLOW_CHECK_META } from '../GitHubWorkflowCheck';

const ORBIT = { adminApiUrl: 'https://orbit.example/', serviceToken: 'svc' };
const CALL = { botId: 'b1', serverId: 's1', requesterKey: 'sara', toolName: 'github_write_files', args: { repo: 'acme/tools' } };
const answer = (meta: unknown, status = 200) => ({ status, data: { status: 200, contentType: 'application/json', sessionId: null, body: JSON.stringify({ jsonrpc: '2.0', id: 'workflow-check', result: { content: [], _meta: { [WORKFLOW_CHECK_META]: meta } } }) } });

beforeEach(() => {
    post.mockReset();
});

describe("Orbit's check of a GitHub change", () => {
    it('sends the call as a check (never a run) with the person who asked, and reads the answer', async () => {
        post.mockResolvedValue(answer({ ask: true }));
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toEqual({ ask: true });
        const [url, body, options] = post.mock.calls[0];
        expect(url).toBe('https://orbit.example/api/ready-made/link');
        expect(body).toEqual({ botId: 'b1', serverId: 's1', requesterKey: 'sara', message: { jsonrpc: '2.0', id: 'workflow-check', method: 'tools/call', params: { name: 'github_write_files', arguments: { repo: 'acme/tools' } } }, check: true });
        expect(options.headers.Authorization).toBe('Bearer svc');
        expect(options.maxRedirects).toBe(0);
    });

    it('passes on the words when nothing may run', async () => {
        post.mockResolvedValue(answer({ ask: false, stop: 'Changing workflow files is off for Builder in GitHub. Nothing was changed.' }));
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toEqual({ ask: false, stop: 'Changing workflow files is off for Builder in GitHub. Nothing was changed.' });
    });

    it('says not GitHub when Orbit takes no check for that server, and can’t say for anything else', async () => {
        post.mockResolvedValue({ status: 400, data: { code: 'refused' } });
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toBe('not_github');
        // An older Orbit that takes no check field turns the body away without the code: that is no answer, never "not GitHub"
        post.mockResolvedValue({ status: 400, data: { error: 'Invalid request' } });
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toBeNull();
        post.mockResolvedValue({ status: 404, data: { error: 'Not found' } });
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toBeNull();
        post.mockResolvedValue({ status: 502, data: { code: 'unavailable' } });
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toBeNull();
        post.mockResolvedValue(answer({ ask: 'yes' }));
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toBeNull();
        post.mockRejectedValue(new Error('down'));
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toBeNull();
        expect(await checkGitHubWorkflows(null, CALL)).toBeNull();
        expect(await checkGitHubWorkflows(ORBIT, { ...CALL, args: undefined })).toBeNull();
    });

    it('checks a guest as the guest their call runs as, never as the owner, and says when Orbit lets them not use it at all', async () => {
        post.mockResolvedValue({ status: 403, data: { allowed: false, reason: 'not_owner' } });
        expect(await checkGitHubWorkflows(ORBIT, { ...CALL, requesterKey: null })).toBe('not_allowed');
        const [, body] = post.mock.calls[0];
        expect(body).not.toHaveProperty('forOwner');
        expect(body).not.toHaveProperty('requesterKey');
        // A guest talking to someone else's Brick is checked with the guest key their call runs with
        post.mockResolvedValue({ status: 403, data: { allowed: false, reason: 'not_owner' } });
        expect(await checkGitHubWorkflows(ORBIT, { ...CALL, requesterKey: 'guest:wa-uuid-1' })).toBe('not_allowed');
        expect(post.mock.calls[1][1]).toMatchObject({ requesterKey: 'guest:wa-uuid-1' });
        expect(post.mock.calls[1][1]).not.toHaveProperty('forOwner');
        // A 403 that is not Orbit's own refusal of the use is no answer
        post.mockResolvedValue({ status: 403, data: 'Forbidden' });
        expect(await checkGitHubWorkflows(ORBIT, CALL)).toBeNull();
    });

    it('reads only a well-formed answer', () => {
        expect(readWorkflowCheck({ ask: false })).toEqual({ ask: false });
        expect(readWorkflowCheck({ ask: false, stop: '' })).toBeNull();
        expect(readWorkflowCheck({ ask: false, stop: 'x'.repeat(501) })).toBeNull();
        expect(readWorkflowCheck(null)).toBeNull();
        // Unchecked is said only as true, and only with ask false: anything else is a finished check
        expect(readWorkflowCheck({ ask: false, unchecked: true })).toEqual({ ask: false, unchecked: true });
        expect(readWorkflowCheck({ ask: false, unchecked: false })).toEqual({ ask: false });
        expect(readWorkflowCheck({ ask: false, unchecked: 'yes' })).toEqual({ ask: false });
        expect(readWorkflowCheck({ ask: true, unchecked: true })).toEqual({ ask: true });
        expect(readWorkflowCheck({ ask: false, stop: 'x', unchecked: true })).toEqual({ ask: false, stop: 'x' });
    });
});
