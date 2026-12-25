import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAGE_AI_TOOL, isPageAiTool, pageAiToolDefinition, runPageAiTool } from '../ai/PageAiTools';

vi.mock('axios', () => ({ default: { post: vi.fn() } }));
const post = vi.mocked(axios.post);
const context = { where: { adminApiUrl: 'http://orbit', serviceToken: 'service' }, botId: 'bot 1', userId: 'person-1' };
const args = { artifact: 'page-1', job: 'Write a bedtime story.', sends: [{ name: 'name', label: 'Name' }], returns: 'A short story' };

describe('give_page_ai_job', () => {
    afterEach(() => vi.resetAllMocks());

    it('tells the page code to use the window protocol and to choose no numbers', () => {
        const { name, description } = pageAiToolDefinition().function;
        expect(name).toBe(PAGE_AI_TOOL);
        expect(isPageAiTool(name)).toBe(true);
        expect(description).toContain('universe: "use-ai"');
        expect(description).toContain('"ai-result"');
        expect(description).toContain('never pick or suggest those numbers');
        // Orbit takes no two fields under one label: the Brick is told before it writes them
        expect(description).toContain('every label different');
    });

    it('sends the job for the person it belongs to, and says it waits for their yes', async () => {
        post.mockResolvedValue({ status: 200, data: { state: 'waiting', hash: 'h' } });
        const answer = await runPageAiTool(args, context);
        expect(post).toHaveBeenCalledWith(
            'http://orbit/api/bots/bot%201/page-ai',
            { requesterKey: 'person-1', artifactId: 'page-1', ask: { job: args.job, sends: args.sends, returns: args.returns } },
            expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer service' }) })
        );
        expect(answer.result).toContain('off until they allow it');
    });

    it('says plainly when it is not their page, and when no clear answer came back', async () => {
        post.mockResolvedValue({ status: 404, data: {} });
        expect((await runPageAiTool(args, context)).error).toContain('not a page of theirs');
        post.mockResolvedValue({ status: 400, data: { error: 'sends: too many' } });
        expect((await runPageAiTool(args, context)).error).toContain('sends: too many');
        post.mockRejectedValue(new Error('timeout'));
        expect((await runPageAiTool(args, context)).error).toContain('may not be saved');
    });
});
