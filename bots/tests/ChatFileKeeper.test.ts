import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatFileKeeper, type FileJob } from '../services/ChatFileKeeper';
import { ArtifactCallError } from '../server/AdminApiService';
import { noteOwnUpload } from '../services/OurUploads';
import type { ParsedFile } from '../services/FileParser';
import { playerIdOf } from '../utils/playerId';

const call = { botId: 'bot1', person: { signedIn: true, identifier: 'uuid-alice', name: 'Alice' }, chat: { kind: 'dm' as const, ref: '!room' } };
const SIGNED = 'https://r2.example.com/user-refs/0b5c1a6e-3f2d-4c8b-9a71-2e4f6d8c0a1b.pdf?X-Amz-Signature=abc';

function job(extra: Partial<FileJob> = {}): FileJob {
    return {
        call,
        personRef: 'uuid-alice',
        upload: { url: SIGNED, name: 'plan.pdf', mimeType: 'application/pdf', mediaType: 'file', sizeBytes: 1200 },
        kind: 'document',
        pages: 3,
        maxTextChars: 2_000_000,
        ...extra,
    };
}

function orbit() {
    let next = 1;
    return {
        addBotFile: vi.fn(async (_call: unknown, file: { name: string }) => ({ file: { ref: `f${next++}`, name: file.name }, hidden: false })),
        keepBotFileText: vi.fn(async () => ({ file: {}, hidden: false })),
        keepBotFileFingerprint: vi.fn(async () => undefined),
    };
}

describe('keeping the files people send (#1508)', () => {
    let admin: ReturnType<typeof orbit>;
    let parse: ReturnType<typeof vi.fn>;
    let keeper: ChatFileKeeper;

    beforeEach(() => {
        admin = orbit();
        parse = vi.fn(async (): Promise<ParsedFile> => ({ type: 'document', text: 'the whole book', summary: 'PDF', mimeType: 'application/pdf' }));
        keeper = new ChatFileKeeper(parse as never, 1);
    });

    it('adds each file with where it is kept, gives its note its id, and keeps the text the reply read whole', async () => {
        const refs: string[] = [];
        const kept = await keeper.keepAll(admin as never, [job({ text: 'all of it', onRef: (ref) => refs.push(ref) })]);
        expect(kept).toEqual(['f1']);
        expect(refs).toEqual(['f1']);
        expect(admin.addBotFile).toHaveBeenCalledWith(call, {
            source: 'person',
            kind: 'document',
            name: 'plan.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 1200,
            store: { bucket: 'user-refs', fileId: '0b5c1a6e-3f2d-4c8b-9a71-2e4f6d8c0a1b.pdf' },
            lengthSeconds: null,
            pages: 3,
        });
        expect(admin.keepBotFileText).toHaveBeenCalledWith(call, 'f1', { from: 0, text: 'all of it', last: true });
        expect(parse).not.toHaveBeenCalled();
    });

    it("sends the content's fingerprint when it has one, and says when the person's Drive is full (the Drive)", async () => {
        const sha = 'a'.repeat(64);
        keeper = new ChatFileKeeper(parse as never, 1, [], async () => ({ sha256: sha, sizeBytes: 9 }));
        await keeper.keepAll(admin as never, [job({ text: 'all of it' })]);
        await vi.waitFor(() => expect(admin.keepBotFileFingerprint).toHaveBeenCalledWith(call, 'f1', sha, 9));
        const onFull = vi.fn();
        admin.addBotFile.mockReset().mockRejectedValue(new ArtifactCallError('drive_full', 409, 'Your Drive is full.'));
        expect(await keeper.keepAll(admin as never, [job({ onFull })])).toEqual([null]);
        expect(onFull).toHaveBeenCalledTimes(1);
        expect(admin.addBotFile).toHaveBeenCalledTimes(1);
    });

    it('measures a file sent without its size when the Drive is near full, and asks once more', async () => {
        keeper = new ChatFileKeeper(parse as never, 1, [], async () => ({ sha256: 'b'.repeat(64), sizeBytes: 9 }));
        const bare = job({ text: 'all of it', onFull: vi.fn() });
        delete bare.upload.sizeBytes;
        const sizes: Array<number | null> = [];
        admin.addBotFile.mockImplementation(async (_call, file) => {
            sizes.push((file as unknown as { sizeBytes: number | null }).sizeBytes);
            if (sizes.length === 1) throw new ArtifactCallError('drive_full', 409, 'Your Drive is full.');
            return { file: { ref: 'f1', name: file.name }, hidden: false };
        });
        expect(await keeper.keepAll(admin as never, [bare])).toEqual(['f1']);
        expect(sizes).toEqual([null, 9]);
        expect(bare.onFull).not.toHaveBeenCalled();
    });

    it('queues size checks with background downloads and keeps the measured fingerprint without downloading twice', async () => {
        let release!: () => void;
        const wait = new Promise<void>((resolve) => { release = resolve; });
        const fingerprint = vi.fn(async (_url: string, size: number | null) => {
            if (size === 1200) await wait;
            return { sha256: 'c'.repeat(64), sizeBytes: size ?? 9 };
        });
        keeper = new ChatFileKeeper(parse as never, 1, [], fingerprint);
        await keeper.keepAll(admin as never, [job()]);
        const bare = job();
        delete bare.upload.sizeBytes;
        admin.addBotFile.mockRejectedValueOnce(new ArtifactCallError('drive_full', 409, 'Your Drive is full.'));
        const second = keeper.keepAll(admin as never, [bare]);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(fingerprint).toHaveBeenCalledTimes(1);
        expect(admin.addBotFile).toHaveBeenCalledTimes(2);
        release();
        expect(await second).toEqual(['f2']);
        await vi.waitFor(() => expect(admin.keepBotFileFingerprint).toHaveBeenCalledWith(call, 'f2', 'c'.repeat(64), 9));
        expect(fingerprint).toHaveBeenCalledTimes(2);
    });

    it('asks nothing more when the person is forgotten while the file is being measured', async () => {
        keeper = new ChatFileKeeper(parse as never, 1, [], async () => {
            keeper.forget('bot1', { everyone: false, userUuids: ['uuid-alice'] });
            return { sha256: 'b'.repeat(64), sizeBytes: 9 };
        });
        const bare = job({ text: 'all of it', onFull: vi.fn() });
        delete bare.upload.sizeBytes;
        admin.addBotFile.mockReset().mockRejectedValue(new ArtifactCallError('drive_full', 409, 'Your Drive is full.'));
        expect(await keeper.keepAll(admin as never, [bare])).toEqual([null]);
        expect(admin.addBotFile).toHaveBeenCalledTimes(1);
        expect(bare.onFull).not.toHaveBeenCalled();
    });

    it('tells Orbit a file is known to be theirs only for a proven nearby upload, or its own upload sent in a direct chat', async () => {
        const nearby = { ...call, chat: { kind: 'nearby' as const, ref: 'bubble' } };
        const own = 'https://cdn.test/2d7e3c80-5b4f-4ead-9c93-4a6b8f0e2c3d.png';
        noteOwnUpload(own, 'bot1', 'uuid-alice');
        const another = 'https://cdn.test/3e8f4d91-6c5a-4fbe-8da4-5b7c9a1f3d4e.png';
        noteOwnUpload(another, 'bot2', 'uuid-alice');
        noteOwnUpload(another, 'bot1', 'uuid-omar');
        const upload = (url: string, uploadProven?: boolean) => ({ url, name: 'a.png', mimeType: 'image/png', ...(uploadProven ? { uploadProven } : {}) });
        const cases: [Partial<FileJob>, boolean][] = [
            [{ call: nearby, upload: upload('https://cdn.test/mine.png', true) }, true],
            [{ call: nearby, upload: upload('https://cdn.test/shown.png') }, false],
            [{ source: 'bot', upload: upload(own) }, true],
            // A link the Brick only sent on may be somebody else's
            [{ source: 'bot', upload: upload('https://cdn.test/sent-on.png') }, false],
            [{ source: 'bot', call: nearby, upload: upload(own) }, false],
            // Uploaded by another Brick, or for another person
            [{ source: 'bot', upload: upload(another) }, false],
            // What the person sent in a direct chat needs no saying
            [{ upload: upload(own) }, false],
        ];
        for (const [extra, proven] of cases) {
            admin.addBotFile.mockClear();
            await keeper.keepAll(admin as never, [job({ kind: 'image', ...extra })]);
            expect((admin.addBotFile.mock.calls[0][1] as { uploadProven?: boolean }).uploadProven).toBe(proven ? true : undefined);
        }
    });

    it("gives a message's files their ids in the order they were sent", async () => {
        const refs: string[] = [];
        await keeper.keepAll(admin as never, [job({ onRef: (ref) => refs.push(`a:${ref}`) }), job({ onRef: (ref) => refs.push(`b:${ref}`) })]);
        expect(refs).toEqual(['a:f1', 'b:f2']);
    });

    it('reads the whole file again afterwards when the reply read only part, up to "Text kept from a file"', async () => {
        await keeper.keepAll(admin as never, [job({ readAgain: { mimeType: 'application/pdf' }, maxTextChars: 5 })]);
        await keeper.idle();
        // Keeping a file for later is the background kind of read, held for this person of this bot
        expect(parse).toHaveBeenCalledWith(SIGNED, 'application/pdf', 5, expect.objectContaining({ owner: 'bot1|uuid-alice', priority: 'background' }));
        // Orbit refuses text past the setting, so it is never sent past it
        expect(admin.keepBotFileText).toHaveBeenCalledWith(call, 'f1', { from: 0, text: 'the w', last: true });
    });

    it('says when a document the reply could not read has no text, and sends none when "Text kept from a file" is 0', async () => {
        await keeper.keepAll(admin as never, [job({ text: null })]);
        expect(admin.keepBotFileText).toHaveBeenCalledWith(call, 'f1', { failed: true });
        admin.keepBotFileText.mockClear();
        await keeper.keepAll(admin as never, [job({ text: 'all of it', maxTextChars: 0 }), job({ text: null, maxTextChars: 0 })]);
        expect(admin.addBotFile).toHaveBeenCalledTimes(3);
        expect(admin.keepBotFileText).not.toHaveBeenCalled();
    });

    it('says when the text could not be read, and keeps nothing for an image or a song', async () => {
        parse.mockResolvedValueOnce({ type: 'document', text: '[Failed to extract PDF content: bad]', summary: 'Failed', mimeType: 'application/pdf' });
        await keeper.keepAll(admin as never, [job({ readAgain: { mimeType: 'application/pdf' } })]);
        await keeper.idle();
        expect(admin.keepBotFileText).toHaveBeenCalledWith(call, 'f1', { failed: true });
        admin.keepBotFileText.mockClear();
        await keeper.keepAll(admin as never, [job({ kind: 'audio', upload: { url: 'https://cdn/x.mp3', name: 'x.mp3', lengthSeconds: 12.6 } })]);
        expect(admin.addBotFile.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'audio', lengthSeconds: 13, store: { url: 'https://cdn/x.mp3' } });
        expect(admin.keepBotFileText).not.toHaveBeenCalled();
    });

    it('tries once more when Orbit could not be reached, never when it said no, and never throws', async () => {
        admin.addBotFile.mockRejectedValueOnce(new ArtifactCallError('orbit_unavailable', 503, 'down'));
        expect(await keeper.keepAll(admin as never, [job()])).toEqual(['f1']);
        expect(admin.addBotFile).toHaveBeenCalledTimes(2);

        admin.addBotFile.mockReset().mockRejectedValue(new ArtifactCallError('signed_link', 422, 'no'));
        expect(await keeper.keepAll(admin as never, [job()])).toEqual([null]);
        expect(admin.addBotFile).toHaveBeenCalledTimes(1);

        admin.addBotFile.mockReset().mockRejectedValue(new ArtifactCallError('orbit_unavailable', 503, 'down'));
        expect(await keeper.keepAll(admin as never, [job()])).toEqual([null]);
        expect(admin.addBotFile).toHaveBeenCalledTimes(2);

        admin.addBotFile.mockReset().mockResolvedValue({ file: { ref: 'f9' }, hidden: false } as never);
        admin.keepBotFileText.mockRejectedValue(new ArtifactCallError('orbit_unavailable', 503, 'down'));
        await expect(keeper.keepAll(admin as never, [job({ text: 'words' })])).resolves.toEqual(['f9']);
    });

    it("drops a file's text that is still waiting when Orbit says to forget that person, and nobody else's", async () => {
        let release!: () => void;
        parse.mockImplementation(async () => {
            await new Promise<void>((resolve) => (release = resolve));
            return { type: 'document', text: 'late words', summary: 'PDF', mimeType: 'application/pdf' };
        });
        await keeper.keepAll(admin as never, [job({ readAgain: { mimeType: 'application/pdf' } })]);
        keeper.forget('bot1', { everyone: false, userUuids: ['uuid-bob'] });
        keeper.forget('bot2', { everyone: true, userUuids: [] });
        keeper.forget('bot1', { everyone: false, userUuids: ['uuid-alice'] });
        release();
        await keeper.idle();
        expect(admin.keepBotFileText).not.toHaveBeenCalled();

        // After the Forget, a new file is kept as usual
        await keeper.keepAll(admin as never, [job({ text: 'new' })]);
        expect(admin.keepBotFileText).toHaveBeenCalledTimes(1);
    });

    it('counts each Forget once, so one Orbit repeats does not drop a file sent after it', async () => {
        const forget = { everyone: false, userUuids: ['uuid-alice'], rows: [{ id: 'fg1', userUuid: 'uuid-alice' }] };
        keeper.forget('bot1', forget);
        admin.addBotFile.mockImplementation(async () => {
            // The same Forget again, in an answer that came while this file was being kept
            keeper.forget('bot1', forget);
            return { file: { ref: 'f1' }, hidden: false } as never;
        });
        const onRef = vi.fn();
        await keeper.keepAll(admin as never, [job({ text: 'words', onRef })]);
        expect(onRef).toHaveBeenCalledWith('f1');
        expect(admin.keepBotFileText).toHaveBeenCalledTimes(1);
        // A new Forget of the same person (a new id) still drops what is waiting
        admin.addBotFile.mockImplementation(async () => {
            keeper.forget('bot1', { everyone: false, userUuids: ['uuid-alice'], rows: [{ id: 'fg2', userUuid: 'uuid-alice' }] });
            return { file: { ref: 'f2' }, hidden: false } as never;
        });
        await keeper.keepAll(admin as never, [job({ text: 'words' })]);
        expect(admin.keepBotFileText).toHaveBeenCalledTimes(1);
    });

    it('drops it when Orbit says to forget everyone the bot talked to', async () => {
        admin.addBotFile.mockImplementation(async () => {
            keeper.forget('bot1', { everyone: true, userUuids: [] });
            return { file: { ref: 'f1' }, hidden: false } as never;
        });
        const onRef = vi.fn();
        await keeper.keepAll(admin as never, [job({ text: 'words', onRef })]);
        expect(onRef).not.toHaveBeenCalled();
        expect(admin.keepBotFileText).not.toHaveBeenCalled();
    });

    describe('who else was there (#1993)', () => {
        const nearby = { ...call, chat: { kind: 'nearby' as const, ref: 'bubble-1' } };
        const added = () => admin.addBotFile.mock.calls.map((one) => one[1] as { others?: string[] });

        it('adds a file from a bubble or meeting room with everyone else who was there', async () => {
            await keeper.keepAll(admin as never, [job({ call: nearby, others: ['uuid-sara', 'uuid-omar'] })]);
            expect(added()[0].others).toEqual(['uuid-sara', 'uuid-omar']);
        });

        it('names nobody when the person was alone with the bot', async () => {
            await keeper.keepAll(admin as never, [job({ call: nearby, others: [] }), job({ call: nearby })]);
            expect(added().map((file) => 'others' in file)).toEqual([false, false]);
        });

        it('never names anyone for a direct message, whatever it was given', async () => {
            await keeper.keepAll(admin as never, [job({ others: ['uuid-sara'] })]);
            expect(added()[0]).not.toHaveProperty('others');
        });

        it('sends no more people than Orbit takes', async () => {
            const crowd = Array.from({ length: 250 }, (_, i) => `uuid-${i}`);
            await keeper.keepAll(admin as never, [job({ call: nearby, others: crowd })]);
            expect(added()[0].others).toEqual(crowd.slice(0, 200));
        });
    });

    it('asks again later when the file reader was busy, and never marks the file as unreadable for that', async () => {
        const answers: ParsedFile[] = [
            { type: 'document', text: "[Couldn't read this Word file: the file reader is busy just now]", summary: 'busy', mimeType: 'application/pdf', outcome: 'busy' },
            { type: 'document', text: 'the whole book', summary: 'PDF', mimeType: 'application/pdf' },
        ];
        parse = vi.fn(async () => answers.shift()!);
        keeper = new ChatFileKeeper(parse as never, 1, [20, 20]);
        await keeper.keepAll(admin as never, [job({ readAgain: { mimeType: 'application/pdf' }, maxTextChars: 5 })]);
        // idle() also waits for the ask-again timers, so no sleeping is needed here
        await keeper.idle();
        expect(parse).toHaveBeenCalledTimes(2);
        expect(admin.keepBotFileText).not.toHaveBeenCalledWith(call, 'f1', { failed: true });
        expect(admin.keepBotFileText).toHaveBeenCalledWith(call, 'f1', { from: 0, text: 'the w', last: true });
    });

    it('gives up quietly when the file reader stays busy: the file stays listed, no text is marked failed', async () => {
        parse = vi.fn(async (): Promise<ParsedFile> => ({ type: 'document', text: "[Couldn't read]", summary: 'busy', mimeType: 'application/pdf', outcome: 'busy' }));
        keeper = new ChatFileKeeper(parse as never, 1, [10]);
        await keeper.keepAll(admin as never, [job({ readAgain: { mimeType: 'application/pdf' } })]);
        await keeper.idle();
        expect(parse).toHaveBeenCalledTimes(2);
        expect(admin.keepBotFileText).not.toHaveBeenCalled();
    });

    it('drops a read that waits out its busy retry when Orbit says to forget the person, and leaves other people\'s retries waiting (CodeRabbit on #2207)', async () => {
        const busy = (): ParsedFile => ({ type: 'document', text: "[Couldn't read]", summary: 'busy', mimeType: 'application/pdf', outcome: 'busy' });
        parse = vi.fn(async () => busy());
        keeper = new ChatFileKeeper(parse as never, 1, [60_000]);
        const bob = { ...call, person: { signedIn: true, identifier: 'uuid-bob', name: 'Bob' } };
        await keeper.keepAll(admin as never, [job({ readAgain: { mimeType: 'application/pdf' } }), job({ call: bob, personRef: 'uuid-bob', readAgain: { mimeType: 'application/pdf' } })]);
        await vi.waitFor(() => expect(parse).toHaveBeenCalledTimes(2));
        // both are waiting out their retry
        expect((keeper as unknown as { retrying: number }).retrying).toBe(2);
        keeper.forget('bot1', { everyone: false, userUuids: ['uuid-alice'] });
        // Alice's wait is gone (counted down once), Bob's is still waiting
        expect((keeper as unknown as { retrying: number }).retrying).toBe(1);
        keeper.forget('bot1', { everyone: false, userUuids: ['uuid-bob'] });
        expect((keeper as unknown as { retrying: number }).retrying).toBe(0);
        // nothing is left for idle() to wait on
        await keeper.idle();
        expect(parse).toHaveBeenCalledTimes(2);
        expect(admin.keepBotFileText).not.toHaveBeenCalled();
    });

    it('drops a waiting read of a person known by their email when Orbit names them by the saved id (#505)', async () => {
        parse = vi.fn(async (): Promise<ParsedFile> => ({ type: 'document', text: "[Couldn't read]", summary: 'busy', mimeType: 'application/pdf', outcome: 'busy' }));
        keeper = new ChatFileKeeper(parse as never, 1, [60_000]);
        await keeper.keepAll(admin as never, [job({ personRef: 'sam@example.com', readAgain: { mimeType: 'application/pdf' } })]);
        await vi.waitFor(() => expect(parse).toHaveBeenCalledTimes(1));
        keeper.forget('bot1', { everyone: false, userUuids: [playerIdOf('sam@example.com')] });
        expect((keeper as unknown as { retrying: number }).retrying).toBe(0);
        await keeper.idle();
    });

    it("ends a read still going for a person Orbit says to forget (its reader is stopped), and keeps nothing of it", async () => {
        let signal: AbortSignal | undefined;
        let finish: (parsed: ParsedFile) => void = () => undefined;
        parse = vi.fn(
            (_url: string, _mime: string, _max: number, options?: { signal?: AbortSignal }) =>
                new Promise<ParsedFile>((resolve) => {
                    signal = options?.signal;
                    finish = resolve;
                })
        );
        keeper = new ChatFileKeeper(parse as never, 1);
        await keeper.keepAll(admin as never, [job({ readAgain: { mimeType: 'application/pdf' } })]);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(signal?.aborted).toBe(false);
        keeper.forget('bot1', { userUuids: ['uuid-alice'], everyone: false, rows: [] } as never);
        expect(signal?.aborted).toBe(true);
        finish({ type: 'document', text: 'late words', summary: 'x', mimeType: 'application/pdf' });
        await keeper.idle();
        expect(admin.keepBotFileText).not.toHaveBeenCalled();
    });
});
