/**
 * A Universe share address in a person's message is not fetched as a web page (its page is only a frame around the
 * artifact): the bot is told to read it with read_artifact (10 Dec).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/FileParser', () => ({
    FileParser: {
        sniffContentType: vi.fn(async () => 'text/html'),
        parseFile: vi.fn(async (url: string) => ({ type: 'webpage', url, mimeType: 'text/html', text: `text of ${url}`, summary: 'Web page' })),
    },
}));

import { FileParser } from '../services/FileParser';
import { BaseBehavior } from '../behaviors/BaseBehavior';
import type { BehaviorConfig } from '../behaviors/BaseBehavior';

const ID = '0b7c1d2e-1111-4222-8333-944455556666';
const LINK = `https://orbit.example/a/${ID}`;

class TestableBehavior extends BaseBehavior {
    constructor(orbit?: { isConfigured: () => boolean; orbitUrls: () => string[] }) {
        super({} as BehaviorConfig);
        (this as unknown as { adminApiService: unknown }).adminApiService = orbit ?? null;
    }
    update(_deltaTime: number): void {}
    onChatMessage(): Promise<void> { return Promise.resolve(); }
    getConversationMemory(_playerId: number): any { return null; }
    generateAIResponseStream(): Promise<void> { return Promise.resolve(); }
    read(message: string, url: string, galleryUrls?: string[]): Promise<string> {
        return this.formatParsedAttachment(message, url, 'text/html', undefined, galleryUrls);
    }
}

const orbit = { isConfigured: () => true, orbitUrls: () => ['https://orbit.example'] };

describe('a Universe share address in the message', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('BOT_ARTIFACTS_ENABLED', 'true');
    });
    afterEach(() => vi.unstubAllEnvs());

    it('is not fetched: the bot is told to read it with read_artifact', async () => {
        const out = await new TestableBehavior(orbit).read(`look ${LINK}`, LINK);
        expect(FileParser.parseFile).not.toHaveBeenCalled();
        expect(out).toContain(`look ${LINK}`);
        expect(out).toContain(`Universe artifact (id ${ID})`);
        expect(out).toContain('read_artifact');
        // A turn without read_artifact (a visitor's, a guest's) is told what to do then too
        expect(out).toContain("say you can't open it here");
        expect(out).not.toContain('WEB PAGE CONTENT');
    });

    it('leaves the other links in the same message read as before', async () => {
        const out = await new TestableBehavior(orbit).read(`${LINK} and https://bawes.net`, LINK, ['https://bawes.net']);
        expect(FileParser.parseFile).toHaveBeenCalledTimes(1);
        expect(vi.mocked(FileParser.parseFile).mock.calls[0][0]).toBe('https://bawes.net');
        expect(out).toContain('text of https://bawes.net');
        expect(out).toContain(`Universe artifact (id ${ID})`);
    });

    it("reads it as a page where the bot has no artifact reader, and another site's /a/ address always", async () => {
        vi.stubEnv('BOT_ARTIFACTS_ENABLED', '');
        expect(await new TestableBehavior(orbit).read(LINK, LINK)).toContain('WEB PAGE CONTENT');
        vi.stubEnv('BOT_ARTIFACTS_ENABLED', 'true');
        expect(await new TestableBehavior().read(LINK, LINK)).toContain('WEB PAGE CONTENT');
        const other = `https://other.example/a/${ID}`;
        expect(await new TestableBehavior(orbit).read(other, other)).toContain('WEB PAGE CONTENT');
    });
});
