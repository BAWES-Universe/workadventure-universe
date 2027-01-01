/**
 * The Brick for guests gets the same chat as every bot (plan v3 section 5): a guest names files and voice notes by their upload
 * receipts, the bot server reads them through the uploader only when the receipt is theirs and the bytes are what was uploaded,
 * reads them the way every bot does, and hears a note once through Orbit's turns. Nothing here reaches a provider.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../mcp/MCPConnector', () => ({ MCPConnector: { clearCache: vi.fn() } }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { BotAPI } from '../server/BotAPI';
import { GuestBrickService, readDelivery, signDelivery, type GuestBrickMedia, type GuestUpload } from '../server/GuestBrickService';
import { CarryNotNowError, copyCarriedMedia, readGuestUpload, type CarryCopy } from '../server/GuestBrickMedia';
import { readCarriedLines } from '../server/GuestBrickService';
import { carriedWords } from '../matrix/MatrixDmBridge';
import { checkReceipt, readReceiptFile, signReceipt, uploaderPathOf } from '../server/UploadReceipts';
import { FileParser } from '../services/FileParser';
import { DmReplyService } from '../server/DmReplyService';
import type { GuestBrickAllowance, GuestBrickSetup } from '../server/AdminApiService';
import { setZipSizeLimits, zipSizeLimits } from '../services/filereading/limits';
import { markedAsPage } from '../services/filereading/pageStore';

const SECRET = 'test-secret';
const GUEST = '5d0a1c3e-1111-4222-8333-944455556666';
const OTHER = '5d0a1c3e-1111-4222-8333-944455550000';
const ROOM_URL = 'https://play.test/@/bawes/main/lobby';
const UPLOADER = 'https://uploader.test';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const receipt = (over: Record<string, unknown> = {}, bytes = new Uint8Array([1, 2, 3])) =>
    signReceipt(
        {
            sub: GUEST,
            aud: 'guest-brick',
            fid: '0b6f3c1e-1111-4222-8333-944455556666.png',
            bkt: null,
            loc: 'https://cdn.test/0b6f3c1e-1111-4222-8333-944455556666.png',
            sha256: sha(bytes),
            name: 'menu.png',
            type: 'image/png',
            size: bytes.byteLength,
            len: 'unmeasured',
            iat: 1,
            exp: Date.now() + 60_000,
            ...over,
        } as never,
        SECRET
    );

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('upload receipts', () => {
    it("are the guest's own, for a chat purpose, signed with the receipt key and not expired", () => {
        expect(checkReceipt(receipt(), SECRET, GUEST, ['guest-brick'])).toMatchObject({ ok: true, claims: { sub: GUEST, name: 'menu.png' } });
        expect(checkReceipt(receipt(), SECRET, OTHER, ['guest-brick'])).toEqual({ ok: false, reason: 'not-yours' });
        expect(checkReceipt(receipt({ aud: 'chat-file' }), SECRET, GUEST, ['guest-brick'])).toEqual({ ok: false, reason: 'not-yours' });
        expect(checkReceipt(receipt({ exp: Date.now() - 1 }), SECRET, GUEST, ['guest-brick'])).toEqual({ ok: false, reason: 'expired' });
        expect(checkReceipt(receipt(), 'another-secret', GUEST, ['guest-brick'])).toEqual({ ok: false, reason: 'invalid' });
        expect(checkReceipt('a.b', SECRET, GUEST, ['guest-brick'])).toEqual({ ok: false, reason: 'invalid' });
        expect(checkReceipt(undefined, SECRET, GUEST, ['guest-brick'])).toEqual({ ok: false, reason: 'invalid' });
        // Claims changed after signing
        const [body, mac] = receipt().split('.');
        const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
        const forged = Buffer.from(JSON.stringify({ ...claims, sub: OTHER })).toString('base64url');
        expect(checkReceipt(`${forged}.${mac}`, SECRET, OTHER, ['guest-brick'])).toEqual({ ok: false, reason: 'invalid' });
    });

    it("read the file through the uploader's own path, never the link the device has", async () => {
        expect(uploaderPathOf({ fid: 'a.png', bkt: null }, `${UPLOADER}/`)).toBe(`${UPLOADER}/upload-file/a.png`);
        expect(uploaderPathOf({ fid: 'a.png', bkt: 'user-refs' }, UPLOADER)).toBe(`${UPLOADER}/chat-file/user-refs/a.png`);
        const fetchBytes = vi.fn(async () => new Uint8Array([1, 2, 3]));
        const check = checkReceipt(receipt(), SECRET, GUEST, ['guest-brick']);
        if (!check.ok) throw new Error('receipt');
        expect(await readReceiptFile(check.claims, UPLOADER, 100, fetchBytes)).toMatchObject({ ok: true });
        expect(fetchBytes).toHaveBeenCalledWith(`${UPLOADER}/upload-file/0b6f3c1e-1111-4222-8333-944455556666.png`, 100);
    });

    it('refuse a replaced file, a gone one and one over the limit', async () => {
        const check = checkReceipt(receipt(), SECRET, GUEST, ['guest-brick']);
        if (!check.ok) throw new Error('receipt');
        expect(await readReceiptFile(check.claims, UPLOADER, 100, async () => new Uint8Array([9, 9, 9]))).toEqual({ ok: false, reason: 'changed' });
        expect(await readReceiptFile(check.claims, UPLOADER, 100, async () => Promise.reject(new Error('HTTP 404')))).toEqual({ ok: false, reason: 'gone' });
        expect(await readReceiptFile(check.claims, UPLOADER, 2, async () => new Uint8Array([1, 2, 3]))).toEqual({ ok: false, reason: 'too-big' });
        expect(await readReceiptFile(check.claims, UPLOADER, 100, async () => Promise.reject(new Error('File too large (over 1MB)')))).toEqual({ ok: false, reason: 'too-big' });
    });

    it('say "not now" for a file the uploader could not be asked about, never "gone"', async () => {
        const check = checkReceipt(receipt(), SECRET, GUEST, ['guest-brick']);
        if (!check.ok) throw new Error('receipt');
        const read = (error: Error) => readReceiptFile(check.claims, UPLOADER, 100, async () => Promise.reject(error));
        expect(await read(new Error('HTTP 410 fetching x'))).toEqual({ ok: false, reason: 'gone' });
        // A name in the link (a file called "photo.timeout", a host called "network") never makes a 4xx or a refusal "not now"
        expect(await read(new Error('HTTP 404 fetching https://cdn.test/chat/photo.timeout'))).toEqual({ ok: false, reason: 'gone' });
        expect(await read(new Error('HTTP 403 fetching https://network.test/clip.aborted?x=fetch%20failed'))).toEqual({ ok: false, reason: 'gone' });
        expect(await read(new Error('Too many redirects (5) fetching https://cdn.test/a-timeout'))).toEqual({ ok: false, reason: 'gone' });
        expect(await read(new Error("URL hostname 'timeout.network' is a private or reserved address"))).toEqual({ ok: false, reason: 'gone' });
        expect(await read(new Error("DNS not answered for 'cdn.test' just now (ETIMEOUT)"))).toEqual({ ok: false, reason: 'not-now' });
        // A link the fetch refuses (an address it must not reach) never changes on its own: never asked again and again
        expect(await read(new Error("URL hostname 'uploader' resolves to a private/internal IP address"))).toEqual({ ok: false, reason: 'gone' });
        expect(await read(new Error('Unsupported URL scheme: ftp:'))).toEqual({ ok: false, reason: 'gone' });
        for (const error of [new Error('HTTP 503 fetching x'), new Error('HTTP 429 fetching x'), new Error('HTTP 408 fetching x'), new Error('The operation was aborted due to timeout'), new Error('fetch failed')]) {
            expect(await read(error)).toEqual({ ok: false, reason: 'not-now' });
        }
        expect(await readGuestUpload(GUEST, receipt(), SECRET, UPLOADER, async () => Promise.reject(new Error('HTTP 502 fetching x')))).toEqual({ ok: false, why: 'not-now' });
    });

    it("read a receipt past its day only for a carry, still only the guest's own and the same bytes", async () => {
        const fetchBytes = async () => new Uint8Array([1, 2, 3]);
        expect(await readGuestUpload(GUEST, receipt({ exp: 1 }), SECRET, UPLOADER, fetchBytes, Date.now(), true)).toMatchObject({ ok: true });
        expect(await readGuestUpload(OTHER, receipt({ exp: 1 }), SECRET, UPLOADER, fetchBytes, Date.now(), true)).toEqual({ ok: false, why: 'refused' });
        expect(await readGuestUpload(GUEST, receipt({ exp: 1 }), SECRET, UPLOADER, async () => new Uint8Array([7]), Date.now(), true)).toEqual({ ok: false, why: 'refused' });
    });

    it("give the guest Brick a guest's upload, or why not", async () => {
        const fetchBytes = async () => new Uint8Array([1, 2, 3]);
        expect(await readGuestUpload(GUEST, receipt(), SECRET, UPLOADER, fetchBytes)).toMatchObject({ ok: true, url: 'https://cdn.test/0b6f3c1e-1111-4222-8333-944455556666.png', type: 'image/png', name: 'menu.png' });
        expect(await readGuestUpload(OTHER, receipt(), SECRET, UPLOADER, fetchBytes)).toEqual({ ok: false, why: 'refused' });
        expect(await readGuestUpload(GUEST, receipt({ exp: 1 }), SECRET, UPLOADER, fetchBytes)).toEqual({ ok: false, why: 'expired' });
        expect(await readGuestUpload(GUEST, receipt(), SECRET, UPLOADER, async () => new Uint8Array([7]))).toEqual({ ok: false, why: 'refused' });
    });

    it.each(['chat-file', 'chat-note'])('do not give the guest Brick an upload made as %s, in a reply or a carry', async (aud) => {
        const fetchBytes = vi.fn(async () => new Uint8Array([1, 2, 3]));
        expect(await readGuestUpload(GUEST, receipt({ aud }), SECRET, UPLOADER, fetchBytes)).toEqual({ ok: false, why: 'refused' });
        expect(await readGuestUpload(GUEST, receipt({ aud, exp: 1 }), SECRET, UPLOADER, fetchBytes, Date.now(), true)).toEqual({ ok: false, why: 'refused' });
        // Turned down on the receipt alone: nothing is fetched
        expect(fetchBytes).not.toHaveBeenCalled();
    });
});

describe('reading checked files', () => {
    it('reads a file from the bytes it was given, and nothing else is fetched while it reads', async () => {
        const url = 'https://cdn.test/notes.txt';
        const bytes = new TextEncoder().encode('Opening hours: 9 to 5').buffer as ArrayBuffer;
        const parsed = await FileParser.withLoadedFiles(new Map([[url, { bytes, type: 'text/plain' }]]), () => FileParser.parseFile(url, 'text/plain'));
        expect(parsed).toMatchObject({ type: 'text', text: 'Opening hours: 9 to 5' });
        await FileParser.withLoadedFiles(new Map([[url, { bytes, type: 'text/plain' }]]), async () => {
            await expect(FileParser.validateUrl('https://example.com/other')).rejects.toThrow(/Only the files already read/);
            await expect(FileParser.fetchBytes('https://example.com/other', 100)).rejects.toThrow(/Only the files already read/);
            expect(await FileParser.sniffContentType(url)).toBe('text/plain');
        });
    });
});

describe("the guest Brick's reading is every bot's reading", () => {
    it('reads a text file into the message and lists only real pictures for the model, from checked bytes', async () => {
        const none = () => undefined;
        const reader = new DmReplyService({ getAIService: none, getAdminApiService: none, getConversationStorage: none, getResponseProcessor: none, getMetricsCollector: none, getConversationMemory: none } as never);
        const text = new TextEncoder().encode('Soup of the day: lentil').buffer as ArrayBuffer;
        const read = await reader.readCheckedFiles(
            'What is on?',
            [
                { url: 'https://cdn.test/a.txt', type: 'text/plain', bytes: text },
                { url: 'https://cdn.test/b.png', type: 'image/png', bytes: new Uint8Array([1]).buffer as ArrayBuffer },
            ],
            1000
        );
        expect(read.text).toContain('What is on?');
        expect(read.text).toContain('Soup of the day: lentil');
        expect(read.text).toContain('[User also sent an image: https://cdn.test/b.png]');
        // The picture goes from its checked bytes, never its stored link (a signed link runs out long before its receipt)
        expect(read.images).toEqual([`data:image/png;base64,${Buffer.from([1]).toString('base64')}`]);
    });
});

const SETUP: GuestBrickSetup = {
    brick: { name: 'Brick', description: 'A helper', characterTextureId: 'brick-orange', chatInstructions: 'You are Brick.' },
    credentials: {
        providerId: 'universe-ai',
        name: 'Universe AI',
        type: 'openai',
        enabled: true,
        endpoint: 'https://ai.test/v1',
        apiKeyEncrypted: 'iv:tag:data',
        model: 'm1',
        temperature: 0.7,
        maxTokens: 900,
        supportsStreaming: true,
        source: 'universe-ai',
        limits: { replyTokens: 900, messages: 4, readChars: 3000, waitSeconds: 7 },
    },
};

function makeService(over: Partial<{ allowance: GuestBrickAllowance; throws: boolean; note: unknown; uploadsAtOnce: number }> = {}) {
    const generate = vi.fn(async (..._args: unknown[]) => {
        if (over.throws) throw new Error('provider down');
        return { content: 'It says the soup of the day.', tokensUsed: 120, latency: 5, usage: { promptTokens: 100, completionTokens: 20 } };
    });
    const admin = {
        isConfigured: vi.fn(() => true),
        getGuestBrick: vi.fn(async () => SETUP),
        claimGuestBrickReply: vi.fn(async (): Promise<GuestBrickAllowance> => over.allowance ?? { allowed: true }),
        finishGuestBrickReply: vi.fn(async () => undefined),
    };
    const notes = {
        canHearGuest: vi.fn(async () => true),
        guestNote: vi.fn(async () => over.note ?? { kind: 'heard', turnId: 'orbit-turn', generation: 2, transcript: 'what is on the menu' }),
        answered: vi.fn(async () => undefined),
        answerFailed: vi.fn(async () => undefined),
        delivered: vi.fn(async () => undefined),
    };
    const media = {
        secret: SECRET,
        notes,
        readUpload: vi.fn(async (guestId: string, value: unknown) =>
            value === 'gone' ? { ok: false, why: 'refused' } : value === 'old' ? { ok: false, why: 'expired' } : value === 'flaky' ? { ok: false, why: 'not-now' } : { ok: true, bytes: new Uint8Array([1, 2, 3]), url: `https://cdn.test/${String(value)}.png`, type: 'image/png', name: 'menu.png', sha256: `sha-${String(value)}` }
        ),
        readFiles: vi.fn(async (text: string, files: { url: string }[]) => ({ text: `${text}\n[User also sent an image: ${files[0].url}]`, images: files.map((file) => file.url) })),
    };
    const providers = { getOrCreateProvider: vi.fn(() => ({ isReady: () => true, generate })) };
    const service = new GuestBrickService(admin as never, providers as never, () => new Date('2026-11-13T08:00:00Z'), media as unknown as GuestBrickMedia, over.uploadsAtOnce !== undefined ? { uploadsAtOnce: over.uploadsAtOnce } : {});
    return { admin, generate, notes, media, service };
}
const ask = (over: Record<string, unknown> = {}) => ({ guestId: GUEST, turnId: 'turn-1', roomUrl: ROOM_URL, message: '', history: [], saidNeedsAccount: false, ...over });

describe('The Brick for guests reads what a guest sends', () => {
    it('reads pictures and files the way every bot does, and only this message’s pictures go to the model', async () => {
        const { generate, media, admin, service } = makeService();
        const answer = await service.reply(ask({ message: 'What does this say?', files: ['r1', 'r2'] }));
        expect(answer).toEqual({ kind: 'reply', text: 'It says the soup of the day.', needsAccount: false });
        expect(media.readUpload).toHaveBeenCalledWith(GUEST, 'r1');
        expect(media.readFiles).toHaveBeenCalledWith('What does this say?', [expect.objectContaining({ url: 'https://cdn.test/r1.png', type: 'image/png' }), expect.objectContaining({ url: 'https://cdn.test/r2.png' })], 3000);
        expect(generate.mock.calls[0][5]).toEqual(['https://cdn.test/r1.png', 'https://cdn.test/r2.png']);
        expect(String(generate.mock.calls[0][1])).toContain('[User also sent an image: https://cdn.test/r1.png]');
        expect(admin.finishGuestBrickReply).toHaveBeenCalledWith('turn-1', expect.objectContaining({ tokensUsed: 120 }));
    });

    it('leaves a PDF’s page pictures out for a model that refuses them or takes none, and answers from the words', async () => {
        const page = `data:image/jpeg;base64,${markedAsPage(Buffer.from('??a page')).toString('base64')}`;
        for (const sees of [true, false]) {
            const { admin, generate, media, service } = makeService();
            media.readFiles.mockResolvedValueOnce({ text: 'words', images: ['https://cdn.test/photo.png', page] });
            const supportsVision = vi.fn(() => sees);
            Object.assign(service, { providers: { getOrCreateProvider: () => ({ isReady: () => true, generate, supportsVision }) } });
            // What the refused call says it used is counted with the answer's
            if (sees) generate.mockResolvedValueOnce({ content: '', error: true, tokensUsed: 30, usage: { promptTokens: 30, completionTokens: 0 } } as never);

            const answer = await service.reply(ask({ message: 'look', files: ['r1'] }));

            expect(answer).toMatchObject({ kind: 'reply' });
            const last = generate.mock.calls.at(-1)!;
            expect(last[5]).toEqual(['https://cdn.test/photo.png']);
            expect(String(last[1])).toContain('could not be looked at');
            expect(generate).toHaveBeenCalledTimes(sees ? 2 : 1);
            expect(admin.finishGuestBrickReply).toHaveBeenCalledWith('turn-1', expect.objectContaining({ tokensUsed: sees ? 150 : 120 }));
        }
    });

    it('asks a guest’s refused pages again only within the same deadline', async () => {
        const page = `data:image/jpeg;base64,${markedAsPage(Buffer.from('??a page')).toString('base64')}`;
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            for (const [took, calls] of [[2_000, 2], [6_000, 1]]) {
                const { generate, media, service } = makeService();
                media.readFiles.mockResolvedValueOnce({ text: 'words', images: [page] });
                Object.assign(service, { providers: { getOrCreateProvider: () => ({ isReady: () => true, generate, supportsVision: () => true }) } });
                generate.mockImplementationOnce(async () => {
                    vi.setSystemTime(Date.now() + took);
                    return { content: '', error: true } as never;
                });

                await service.reply(ask({ message: 'look', files: ['r1'] }));

                expect(generate).toHaveBeenCalledTimes(calls);
                const first = generate.mock.calls[0];
                if (calls === 2) {
                    const again = generate.mock.calls[1];
                    expect((again[2] as { settings: { timeout: number } }).settings.timeout).toBe((first[2] as { settings: { timeout: number } }).settings.timeout - took);
                    expect(again[4]).toBe(first[4]);
                }
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('takes a wait that is not a whole number of milliseconds', async () => {
        const page = `data:image/jpeg;base64,${markedAsPage(Buffer.from('??a page')).toString('base64')}`;
        const before = SETUP.credentials.limits;
        SETUP.credentials.limits = { ...before, waitSeconds: 1.001 } as never;
        try {
            const { generate, media, service } = makeService();
            media.readFiles.mockResolvedValueOnce({ text: 'words', images: [page] });
            Object.assign(service, { providers: { getOrCreateProvider: () => ({ isReady: () => true, generate, supportsVision: () => true }) } });
            expect(await service.reply(ask({ message: 'look', files: ['r1'] }))).toMatchObject({ kind: 'reply' });
        } finally {
            SETUP.credentials.limits = before;
        }
    });

    it('has Orbit’s ZIP sizes before the guest’s files are read', async () => {
        setZipSizeLimits({});
        SETUP.credentials.limits = { ...SETUP.credentials.limits, zipTotalBytes: 3 * 1024 * 1024, zipFileBytes: 1024 * 1024 } as never;
        const { media, service } = makeService();
        let atRead = {};
        media.readFiles.mockImplementationOnce(async (text: string) => ((atRead = zipSizeLimits()), { text, images: [] }));
        await service.reply(ask({ files: ['r1'] }));
        expect(atRead).toEqual({ maxTotalBytes: 3 * 1024 * 1024, maxMemberBytes: 1024 * 1024 });
        setZipSizeLimits({});
    });

    it('leaves a newer answer standing over the sizes that came with the guest’s setup', async () => {
        SETUP.credentials.limits = { ...SETUP.credentials.limits, zipTotalBytes: 30 * 1024 * 1024 } as never;
        const { admin, service } = makeService();
        // Another bot asks Orbit and is answered while the guest's setup is still on its way
        admin.getGuestBrick.mockImplementationOnce(async () => (setZipSizeLimits({ zipTotalBytes: 2 * 1024 * 1024 }), SETUP));
        await service.reply(ask({ files: ['r1'] }));
        expect(zipSizeLimits()).toEqual({ maxTotalBytes: 2 * 1024 * 1024 });
        setZipSizeLimits({});
    });

    it("refuses a file that is not the guest's, or gone, before anything is counted; an expired receipt is renewed by the device", async () => {
        const { admin, generate, service } = makeService();
        expect(await service.reply(ask({ files: ['gone'] }))).toEqual({ kind: 'upload', why: 'refused' });
        expect(await service.reply(ask({ files: ['old'] }))).toEqual({ kind: 'upload', why: 'expired' });
        expect(await service.reply(ask({ files: Array.from({ length: 11 }, (_, i) => `r${i}`) }))).toEqual({ kind: 'upload', why: 'refused' });
        // The uploader could not be asked just now: never "gone", the guest sends it again in a moment
        expect(await service.reply(ask({ files: ['flaky'] }))).toEqual({ kind: 'busy' });
        expect(await service.reply(ask({ note: 'flaky' }))).toEqual({ kind: 'unheard', why: 'busy' });
        expect(admin.claimGuestBrickReply).not.toHaveBeenCalled();
        expect(generate).not.toHaveBeenCalled();
    });

    it('reads only so many guests\' files and notes at once, across guests, and says busy for one more instead of reading it', async () => {
        const { media, generate, admin, service } = makeService({ uploadsAtOnce: 2 });
        const finish: Array<() => void> = [];
        const read = media.readUpload.getMockImplementation()!;
        media.readUpload.mockImplementation((guestId: string, value: unknown) => new Promise((resolve) => finish.push(() => resolve(read(guestId, value)))) as never);
        const first = service.reply(ask({ guestId: 'guest-a', files: ['r1'] }));
        const second = service.reply(ask({ guestId: 'guest-b', note: 'n1' }));
        expect(await service.reply(ask({ guestId: 'guest-c', files: ['r2'] }))).toEqual({ kind: 'busy' });
        expect(await service.reply(ask({ guestId: 'guest-d', note: 'n2' }))).toEqual({ kind: 'unheard', why: 'busy' });
        expect(media.readUpload).toHaveBeenCalledTimes(2);
        // Words alone are never held back by others' files
        expect(await service.reply(ask({ guestId: 'guest-e', message: 'Hi' }))).toMatchObject({ kind: 'reply' });
        finish.forEach((go) => go());
        await first;
        await second;
        // Room again once they are done
        media.readUpload.mockImplementation(read);
        expect(await service.reply(ask({ guestId: 'guest-c', files: ['r2'] }))).toMatchObject({ kind: 'reply' });
        expect(generate).toHaveBeenCalled();
        expect(admin.claimGuestBrickReply).not.toHaveBeenCalledWith(expect.objectContaining({ guestId: 'guest-d' }));
    });

    it('hears a voice note once, answers its words, and keeps the answer until the device has it', async () => {
        const { generate, notes, admin, service } = makeService();
        const answer = await service.reply(ask({ note: 'n1' }));
        expect(answer).toMatchObject({ kind: 'reply', text: 'It says the soup of the day.', heard: 'what is on the menu' });
        expect(readDelivery(SECRET, GUEST, (answer as { delivery: string }).delivery)).toBe('orbit-turn');
        expect(notes.guestNote).toHaveBeenCalledWith(expect.objectContaining({ guestId: GUEST, roomUrl: ROOM_URL, turnId: 'turn-1', bytes: new Uint8Array([1, 2, 3]) }));
        expect(String(generate.mock.calls[0][1])).toBe('what is on the menu');
        expect(notes.answered).toHaveBeenCalledWith('orbit-turn', 2, 'It says the soup of the day.');
        expect(admin.finishGuestBrickReply).toHaveBeenCalledWith('turn-1', expect.objectContaining({ tokensUsed: 120 }));
        // The device says it has it: the kept copy goes, for this guest only
        expect(await service.delivered(GUEST, (answer as { delivery: string }).delivery)).toBe(true);
        expect(notes.delivered).toHaveBeenCalledWith('orbit-turn');
        expect(await service.delivered(OTHER, (answer as { delivery: string }).delivery)).toBe(false);
        expect(await service.delivered(GUEST, signDelivery('another', GUEST, 'orbit-turn'))).toBe(false);
    });

    it('sends a kept answer again for the same note, without the model and without counting it again', async () => {
        const { generate, admin, service } = makeService({ allowance: { allowed: true, counted: false } as GuestBrickAllowance, note: { kind: 'answered', turnId: 'orbit-turn', transcript: 'menu?', answer: `Soup. ${'[NEEDS_ACCOUNT]'}` } });
        expect(await service.reply(ask({ note: 'n1' }))).toMatchObject({ kind: 'reply', text: 'Soup.', needsAccount: true, heard: 'menu?' });
        expect(generate).not.toHaveBeenCalled();
        expect(admin.finishGuestBrickReply).not.toHaveBeenCalled();
    });

    it('says why a note was not heard, and gives the reply back', async () => {
        for (const [note, expected] of [
            [{ kind: 'refused', why: 'too-long', longestSeconds: 300 }, { kind: 'unheard', why: 'too-long', longestSeconds: 300 }],
            [{ kind: 'refused', why: 'busy' }, { kind: 'unheard', why: 'busy' }],
            [{ kind: 'expired' }, { kind: 'unheard', why: 'expired' }],
            [{ kind: 'uncertain' }, { kind: 'unheard', why: 'uncertain' }],
        ] as const) {
            const { generate, admin, service } = makeService({ note });
            expect(await service.reply(ask({ note: 'n1' }))).toEqual(expected);
            expect(generate).not.toHaveBeenCalled();
            expect(admin.finishGuestBrickReply).toHaveBeenCalledWith('turn-1', { failed: true });
        }
    });

    it('runs the model once for a note asked twice whose answer was never recorded, and sends the totals once', async () => {
        const { generate, notes, admin, service } = makeService();
        // The first try answers, but Orbit does not keep the answer; the reply to the device is lost too
        notes.answered.mockRejectedValueOnce(new Error('orbit down'));
        expect(await service.reply(ask({ note: 'n1' }))).toMatchObject({ kind: 'reply', text: 'It says the soup of the day.' });
        // The model ran: the try stays counted, never given back or marked failed, so a retry is not counted again
        expect(admin.finishGuestBrickReply).not.toHaveBeenCalledWith('turn-1', { failed: true });
        expect(notes.answerFailed).not.toHaveBeenCalled();
        // The device asks again at once: the note is still in its answering state for this turn, so Orbit refuses it as busy
        // and nothing runs a second time
        admin.claimGuestBrickReply.mockResolvedValueOnce({ allowed: true, counted: false } as GuestBrickAllowance);
        notes.guestNote.mockResolvedValueOnce({ kind: 'refused', why: 'busy' });
        expect(await service.reply(ask({ note: 'n1' }))).toEqual({ kind: 'unheard', why: 'busy' });
        expect(generate).toHaveBeenCalledTimes(1);
        expect(admin.finishGuestBrickReply).toHaveBeenCalledTimes(1);
        // Later, a turn is granted the answer lease again: Orbit says it was counted already, and the note has its words but no answer
        admin.claimGuestBrickReply.mockResolvedValueOnce({ allowed: true, counted: false } as GuestBrickAllowance);
        expect(await service.reply(ask({ note: 'n1' }))).toEqual({ kind: 'unheard', why: 'uncertain' });
        expect(generate).toHaveBeenCalledTimes(1);
        expect(admin.finishGuestBrickReply).toHaveBeenCalledTimes(1);
        expect(admin.finishGuestBrickReply).toHaveBeenCalledWith('turn-1', expect.objectContaining({ tokensUsed: 120 }));
        // The answer stage is handed back, so the words stay at Orbit
        expect(notes.answerFailed).toHaveBeenCalledWith('orbit-turn', 2);
    });

    it('keeps the words of a note whose answer failed, so the next try does not hear it again', async () => {
        const { notes, admin, service } = makeService({ throws: true });
        expect(await service.reply(ask({ note: 'n1' }))).toEqual({ kind: 'failed' });
        expect(notes.answerFailed).toHaveBeenCalledWith('orbit-turn', 2);
        expect(notes.answered).not.toHaveBeenCalled();
        expect(admin.finishGuestBrickReply).toHaveBeenCalledWith('turn-1', { failed: true });
    });

    it('says what it can take: files with receipts, notes when Orbit hears for guests', async () => {
        const { service, notes } = makeService();
        expect(await service.canTake()).toEqual({ files: true, notes: true });
        notes.canHearGuest.mockResolvedValueOnce(false);
        expect(await service.canTake()).toEqual({ files: true, notes: false });
        const bare = new GuestBrickService({ isConfigured: () => true } as never, {} as never);
        expect(await bare.canTake()).toEqual({ files: false, notes: false });
        expect(await bare.reply(ask({ files: ['r1'] }))).toEqual({ kind: 'upload', why: 'refused' });
    });
});

describe('POST /api/guest-brick/reply with files and notes, and the delivery', () => {
    const adminApiService = { isConfigured: vi.fn(), validateSessionToken: vi.fn(), checkDmAccess: vi.fn() };
    const guestBrick = { available: vi.fn(() => true), reply: vi.fn(), canTake: vi.fn(), delivered: vi.fn() };
    let server: Server;
    let base: string;
    const token = (identifier: string) => jwt.sign({ identifier }, SECRET, { algorithm: 'HS256' });

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        process.env.SECRET_KEY = SECRET;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const app = (new BotAPI({ getAccessGate: vi.fn() } as never, adminApiService as never, {} as never, [], { guestBrick: guestBrick as never }) as any).app;
        server = await new Promise<Server>((resolve) => {
            const started = app.listen(0, () => resolve(started));
        });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        delete process.env.SECRET_KEY;
    });
    beforeEach(() => {
        guestBrick.reply.mockReset().mockResolvedValue({ kind: 'reply', text: 'Soup.', needsAccount: false });
        guestBrick.available.mockReturnValue(true);
    });
    const post = (path: string, body: unknown, who = GUEST) =>
        fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WA-Auth': token(who) }, body: JSON.stringify(body) });
    const message = { turnId: 'turn-1', roomUrl: ROOM_URL, message: '', history: [] };

    it('takes a picture, a file or a note with no words, and refuses a message with nothing at all', async () => {
        expect((await post('/api/guest-brick/reply', { ...message, files: ['r1'] })).status).toBe(200);
        expect(guestBrick.reply).toHaveBeenLastCalledWith(expect.objectContaining({ files: ['r1'], message: '' }));
        expect((await post('/api/guest-brick/reply', { ...message, note: 'n1' })).status).toBe(200);
        expect(guestBrick.reply).toHaveBeenLastCalledWith(expect.objectContaining({ note: 'n1' }));
        guestBrick.reply.mockClear();
        expect((await post('/api/guest-brick/reply', message)).status).toBe(400);
        expect((await post('/api/guest-brick/reply', { ...message, files: 'r1' })).status).toBe(400);
        expect((await post('/api/guest-brick/reply', { ...message, files: Array.from({ length: 11 }, () => 'r') })).status).toBe(400);
        expect((await post('/api/guest-brick/reply', { ...message, note: 7 })).status).toBe(400);
        expect(guestBrick.reply).not.toHaveBeenCalled();
    });

    it('says what the Brick for guests takes now', async () => {
        guestBrick.canTake.mockResolvedValueOnce({ files: true, notes: false });
        const response = await fetch(`${base}/api/guest-brick/media`, { headers: { 'X-WA-Auth': token(GUEST) } });
        expect(await response.json()).toEqual({ files: true, notes: false, carryParts: true });
    });

    it("closes a kept answer only for the guest it was for", async () => {
        guestBrick.delivered.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        expect((await post('/api/guest-brick/delivered', { delivery: 'd' })).status).toBe(204);
        expect(guestBrick.delivered).toHaveBeenLastCalledWith(GUEST, 'd');
        expect((await post('/api/guest-brick/delivered', { delivery: 'd' })).status).toBe(403);
        expect((await post('/api/guest-brick/delivered', { delivery: 'd' }, 'alice@example.test')).status).toBe(404);
    });
});

describe("a guest's pictures, files and notes come along when they sign in (plan v3 section 7)", () => {
    const LINE = {
        from: 'guest',
        text: '🎤 Voice message',
        label: true,
        at: 5,
        media: [{ kind: 'note', name: 'voice message.oga', type: 'audio/ogg', receipt: 'r-note', duration: 3, heard: 'where is the coffee' }],
    };

    it('reads media lines a device brings, with no words of their own, and keeps receipts out of the budget', () => {
        const lines = readCarriedLines([LINE, { from: 'guest', text: 'and this', at: 6, media: [{ kind: 'file', name: 'menu.png', type: 'image/png', receipt: 'r-pic' }] }, { from: 'brick', text: 'Upstairs.', at: 7, media: [{ kind: 'file', receipt: 'x' }] }]);
        expect(lines).toEqual([
            { from: 'guest', text: '🎤 Voice message', label: true, at: 5, media: [{ kind: 'note', name: 'voice message.oga', type: 'audio/ogg', receipt: 'r-note', duration: 3, heard: 'where is the coffee' }] },
            { from: 'guest', text: 'and this', at: 6, media: [{ kind: 'file', name: 'menu.png', type: 'image/png', receipt: 'r-pic' }] },
            // The Brick's lines never carry media
            { from: 'brick', text: 'Upstairs.', at: 7 },
        ]);
        expect(readCarriedLines([{ from: 'guest', text: '', at: 1, media: [{ kind: 'file', name: 'a.png', type: 'image/png', receipt: 'r' }] }])).toHaveLength(1);
        // At most 20 media in one chat: the oldest beyond that stay as words
        const many = Array.from({ length: 25 }, (_, index) => ({ from: 'guest', text: `pic ${index}`, at: index + 1, media: [{ kind: 'file', name: `${index}.png`, type: 'image/png', receipt: `r${index}` }] }));
        const kept = readCarriedLines(many);
        expect(kept.filter((line) => line.media).length).toBe(20);
        expect(kept.at(-1)?.media).toBeDefined();
    });

    it('says a carried line in words for the message text', () => {
        expect(carriedWords({ from: 'guest', text: '🎤 Voice message', label: true, at: 1, media: [{ kind: 'note', name: 'n', type: 'audio/ogg', heard: 'hi there' }] })).toBe('(voice note) hi there');
        expect(carriedWords({ from: 'guest', text: 'look', at: 1, media: [{ kind: 'file', name: 'menu.png', type: 'image/png' }, { kind: 'file', name: 'a.pdf', type: 'application/pdf' }] })).toBe('look (sent a picture: menu.png) (sent a file: a.pdf)');
    });

    const copySteps = (over: Partial<CarryCopy> = {}): CarryCopy & { [K in 'handed' | 'read' | 'store']: ReturnType<typeof vi.fn> } =>
        ({
            handed: vi.fn(async () => true),
            read: vi.fn(async (receipt: string) => (receipt === 'r-gone' ? { ok: false, why: 'refused' } : { ok: true, bytes: new Uint8Array([1, 2]), url: 'guest-link', type: 'audio/ogg', name: 'voice message.oga', sha256: 's' })),
            store: vi.fn(async () => 'https://cdn.test/copy.oga'),
            ...over,
        }) as never;

    it("copies them into the person's own storage when Orbit handed the guest's chat to them, never leaving a receipt", async () => {
        const steps = copySteps();
        const lines = await copyCarriedMedia(`g-${Math.random()}`, readCarriedLines([LINE]), steps);
        expect(lines[0].media).toEqual([{ kind: 'note', name: 'voice message.oga', type: 'audio/ogg', duration: 3, heard: 'where is the coffee', url: 'https://cdn.test/copy.oga' }]);
        expect(steps.store).toHaveBeenCalledWith(new Uint8Array([1, 2]), 'audio/ogg', 'voice message.oga');
        expect(JSON.stringify(lines)).not.toContain('r-note');
    });

    it("copies nothing when the chat was not handed to this person, and a gone file keeps its line as gone", async () => {
        const notHanded = copySteps({ handed: vi.fn(async () => false) });
        const lines = await copyCarriedMedia(`g-${Math.random()}`, readCarriedLines([LINE]), notHanded);
        expect(lines[0].media?.[0]).toMatchObject({ gone: true, heard: 'where is the coffee' });
        expect(notHanded.read).not.toHaveBeenCalled();

        const steps = copySteps();
        const gone = await copyCarriedMedia(`g-${Math.random()}`, readCarriedLines([{ ...LINE, media: [{ ...LINE.media[0], receipt: 'r-gone' }] }]), steps);
        expect(gone[0].media?.[0]).toMatchObject({ gone: true });
        expect(steps.store).not.toHaveBeenCalled();
    });

    it('copies a file once for a carry asked again (its chat was not there yet)', async () => {
        const steps = copySteps();
        const guest = `g-${Math.random()}`;
        await copyCarriedMedia(guest, readCarriedLines([LINE]), steps);
        const again = await copyCarriedMedia(guest, readCarriedLines([LINE]), steps);
        expect(steps.store).toHaveBeenCalledTimes(1);
        expect(again[0].media?.[0].url).toBe('https://cdn.test/copy.oga');
    });

    it('says "not now" when storage or the hand-over check fails, and copies when the carry is asked again', async () => {
        const steps = copySteps();
        steps.store.mockRejectedValueOnce(new Error('storage down'));
        const guest = `g-${Math.random()}`;
        await expect(copyCarriedMedia(guest, readCarriedLines([LINE]), steps)).rejects.toBeInstanceOf(CarryNotNowError);
        const again = await copyCarriedMedia(guest, readCarriedLines([LINE]), steps);
        expect(steps.store).toHaveBeenCalledTimes(2);
        expect(again[0].media?.[0].url).toBe('https://cdn.test/copy.oga');

        // The uploader could not be asked about a file: the part waits, nothing is marked gone
        const flaky = copySteps({ read: vi.fn(async () => ({ ok: false as const, why: 'not-now' as const })) });
        await expect(copyCarriedMedia(`g-${Math.random()}`, readCarriedLines([LINE]), flaky)).rejects.toBeInstanceOf(CarryNotNowError);
        expect(flaky.store).not.toHaveBeenCalled();

        // Orbit could not be asked: never taken as "not handed", so nothing is marked gone
        const offline = copySteps({ handed: vi.fn(async () => Promise.reject(new Error('timeout'))) });
        await expect(copyCarriedMedia(`g-${Math.random()}`, readCarriedLines([LINE]), offline)).rejects.toBeInstanceOf(CarryNotNowError);
        expect(offline.read).not.toHaveBeenCalled();
    });

    it('on a retry of a part with two files, reuses the file already stored and stores only the one that failed', async () => {
        const two = [
            {
                from: 'guest' as const,
                text: 'two files',
                at: 9,
                media: [
                    { kind: 'file' as const, name: 'a.png', type: 'image/png', receipt: 'r-a' },
                    { kind: 'file' as const, name: 'b.png', type: 'image/png', receipt: 'r-b' },
                ],
            },
        ];
        const steps = copySteps();
        // The first file is stored; storing the second fails
        steps.store.mockResolvedValueOnce('https://cdn.test/a.png').mockRejectedValueOnce(new Error('storage down'));
        const guest = `g-${Math.random()}`;
        await expect(copyCarriedMedia(guest, readCarriedLines(two), steps)).rejects.toBeInstanceOf(CarryNotNowError);
        expect(steps.store).toHaveBeenCalledTimes(2);

        // The same part again: the first file's copy is reused, and only the second is stored
        steps.store.mockResolvedValueOnce('https://cdn.test/b.png');
        const again = await copyCarriedMedia(guest, readCarriedLines(two), steps);
        expect(steps.store).toHaveBeenCalledTimes(3);
        expect(again[0].media?.map((one) => one.url)).toEqual(['https://cdn.test/a.png', 'https://cdn.test/b.png']);
        // Orbit's receipt for the first file was read once only, and the second twice (once for the try that failed)
        expect(steps.read.mock.calls.filter((call) => call[0] === 'r-a')).toHaveLength(1);
        expect(steps.read.mock.calls.filter((call) => call[0] === 'r-b')).toHaveLength(2);
    });

    it('gives a file to a carry whose budget fits when other carries with less budget keep starting the copy first', async () => {
        const guest = `g-${Math.random()}`;
        const big = new Uint8Array(59 * 1024 * 1024);
        const small = new Uint8Array(2 * 1024 * 1024);
        const pending: Array<() => void> = [];
        const steps = copySteps({
            read: vi.fn(async (receipt: string): Promise<GuestUpload> => {
                if (receipt === 'r-big') return { ok: true, bytes: big, url: 'g', type: 'image/png', name: 'big.png', sha256: 's' };
                // The file is read when the test lets it: the store yields between steps
                await new Promise<void>((resolve) => pending.push(resolve));
                return { ok: true, bytes: small, url: 'g', type: 'image/png', name: 'f.png', sha256: 's' };
            }),
            store: vi.fn(async (bytes: Uint8Array) => `https://cdn.test/${bytes.byteLength}`),
        });
        const lineOf = (...receipts: string[]) => readCarriedLines([{ from: 'guest' as const, text: 'files', at: 1, media: receipts.map((r) => ({ kind: 'file' as const, name: `${r}.png`, type: 'image/png', receipt: r })) }]);
        const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
        // A has 1 MiB left after a 59 MiB file and asks for the 2 MiB file twice; B has all 60 MiB and asks once, while A's copy is being made
        const a = copyCarriedMedia(guest, lineOf('r-big', 'r-f', 'r-f'), steps);
        await flush();
        const b = copyCarriedMedia(guest, lineOf('r-f'), steps);
        await flush();
        // Each copy that is waiting is let through, one after the other, until nothing is waiting
        for (let round = 0; round < 6; round++) {
            pending.splice(0).forEach((resolve) => resolve());
            await flush();
        }
        const [carriedA, carriedB] = await Promise.all([a, b]);
        expect(carriedB[0].media?.[0]).toMatchObject({ url: `https://cdn.test/${small.byteLength}` });
        expect(carriedB[0].media?.[0]).not.toHaveProperty('gone');
        // A's own two lines of the 2 MiB file are gone: its budget cannot hold it
        expect(carriedA[0].media?.slice(1).every((one) => one.gone === true)).toBe(true);
    });

    it('still gives the file to a carry whose budget fits after more than three copies were started first by carries with less budget', async () => {
        const guest = `g-${Math.random()}`;
        const big = new Uint8Array(59 * 1024 * 1024);
        const small = new Uint8Array(2 * 1024 * 1024);
        const pending: Array<() => void> = [];
        const steps = copySteps({
            read: vi.fn(async (receipt: string): Promise<GuestUpload> => {
                if (receipt === 'r-big') return { ok: true, bytes: big, url: 'g', type: 'image/png', name: 'big.png', sha256: 's' };
                await new Promise<void>((resolve) => pending.push(resolve));
                return { ok: true, bytes: small, url: 'g', type: 'image/png', name: 'f.png', sha256: 's' };
            }),
            store: vi.fn(async (bytes: Uint8Array) => `https://cdn.test/${bytes.byteLength}`),
        });
        const lineOf = (...receipts: string[]) => readCarriedLines([{ from: 'guest' as const, text: 'files', at: 1, media: receipts.map((r) => ({ kind: 'file' as const, name: `${r}.png`, type: 'image/png', receipt: r })) }]);
        const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
        // A has 1 MiB left and carries the 2 MiB file eight times: it starts eight copies, one after another; B (all 60 MiB) asks once, meanwhile
        const a = copyCarriedMedia(guest, lineOf('r-big', ...Array<string>(8).fill('r-f')), steps);
        await flush();
        const b = copyCarriedMedia(guest, lineOf('r-f'), steps);
        await flush();
        for (let round = 0; round < 30; round++) {
            pending.splice(0).forEach((resolve) => resolve());
            await flush();
        }
        const [carriedA, carriedB] = await Promise.all([a, b]);
        expect(carriedB[0].media?.[0]).toMatchObject({ url: `https://cdn.test/${small.byteLength}` });
        expect(carriedB[0].media?.[0]).not.toHaveProperty('gone');
        expect(carriedA[0].media?.slice(1).every((one) => one.gone === true)).toBe(true);
    });

    it('keeps the name of each line a device brings in parts', () => {
        expect(readCarriedLines([{ ...LINE, id: '17.3' }, { from: 'brick', text: 'ok', at: 2, id: 'bad id!' }]).map((line) => line.id)).toEqual(['17.3', undefined]);
    });

    describe('POST /api/bots/:botId/carried-chat with media', () => {
        const BRICK = 'brick-1';
        const ALICE = '@alice:matrix.test';
        const adminApiService = { validateSessionToken: vi.fn(), checkDmAccess: vi.fn() };
        const carryGuestChat = vi.fn();
        const carryCopy = vi.fn();
        const carryBrick = vi.fn();
        let server: Server;
        let base: string;
        beforeAll(async () => {
            vi.spyOn(console, 'log').mockImplementation(() => undefined);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const app = (new BotAPI({ getAccessGate: vi.fn() } as never, adminApiService as never, {} as never, [], { carryGuestChat, carryCopy, carryBrick }) as any).app;
            server = await new Promise<Server>((resolve) => {
                const started = app.listen(0, () => resolve(started));
            });
            base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        });
        afterAll(async () => {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        });
        beforeEach(() => {
            adminApiService.validateSessionToken.mockResolvedValue({ userId: 'u1', uuid: 'uuid-alice', email: 'a@b.c' });
            adminApiService.checkDmAccess.mockResolvedValue({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } });
            carryGuestChat.mockReset().mockResolvedValue('sent');
            carryCopy.mockReset();
            carryBrick.mockReset().mockResolvedValue(true);
        });
        const carry = (lines: unknown) =>
            fetch(`${base}/api/bots/${BRICK}/carried-chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer orb_sess_v2_${'a'.repeat(64)}` },
                body: JSON.stringify({ chatId: ALICE, carryId: GUEST, lines }),
            });

        it('copies for the guest the hand-over names and the person the session names', async () => {
            carryCopy.mockReturnValue(copySteps());
            expect((await carry([LINE])).status).toBe(200);
            expect(carryCopy).toHaveBeenCalledWith(GUEST, 'uuid-alice');
            expect(carryGuestChat.mock.calls[0][3][0].media[0]).toMatchObject({ url: 'https://cdn.test/copy.oga' });
        });

        it('says "ask again" and says nothing when Orbit can\'t check the hand-over now', async () => {
            carryCopy.mockReturnValue(copySteps({ handed: vi.fn(async () => Promise.reject(new Error('timeout'))) }));
            const response = await carry([LINE]);
            expect(response.status).toBe(503);
            expect(await response.json()).toMatchObject({ code: 'cannot_check' });
            expect(carryGuestChat).not.toHaveBeenCalled();
        });

        it('copies nothing into a bot that is not their Brick', async () => {
            carryBrick.mockResolvedValue(false);
            carryCopy.mockReturnValue(copySteps());
            const response = await carry([LINE]);
            expect(response.status).toBe(403);
            expect(await response.json()).toMatchObject({ code: 'not_allowed' });
            expect(carryCopy).not.toHaveBeenCalled();
            expect(carryGuestChat).not.toHaveBeenCalled();
        });

        it('brings media as gone when nothing can copy here, never with a receipt', async () => {
            carryCopy.mockReturnValue(null);
            expect((await carry([LINE])).status).toBe(200);
            const sent = carryGuestChat.mock.calls[0][3];
            expect(sent[0].media[0]).toMatchObject({ gone: true, heard: 'where is the coffee' });
            expect(JSON.stringify(sent)).not.toContain('r-note');
        });
    });
});
