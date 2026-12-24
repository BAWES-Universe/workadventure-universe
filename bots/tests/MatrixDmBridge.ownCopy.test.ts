/** Which stored file a Brick's own direct-chat file is listed by, and when it is known to be that Brick's upload for that person. */
import { describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import { isOwnUpload, noteOwnUpload } from '../services/OurUploads';

const owner = { botId: 'bot1', person: 'uuid-alice' };
const outside = 'https://cdn.test/9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d.png';
const copyAt = 'https://cdn.test/0f1e2d3c-4b5a-4697-8877-665544332211.png';

/** The bridge's own copy step, with the uploader answering `copy` (null: it refused the file). */
function bridge(copy: string | null) {
    const uploadAttachment = vi.fn(async () => copy);
    const made = Object.create(MatrixDmBridge.prototype);
    Object.assign(made, { deps: { uploadAttachment } });
    const keep = (url: string, who = owner, again = false): Promise<string | null> =>
        made.keepCopy({ url, mediaType: 'file', again }, Buffer.from('x'), 'image/png', 'a.png', who);
    return { keep, uploadAttachment };
}

describe("a Brick's own copy of a file it sent in a direct chat", () => {
    it('is the upload itself when the Brick made it for this person: there is no second copy', async () => {
        const made = 'https://cdn.test/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d.md';
        noteOwnUpload(made, 'bot1', 'uuid-alice');
        const { keep, uploadAttachment } = bridge(copyAt);
        expect(await keep(made)).toBeNull();
        expect(uploadAttachment).not.toHaveBeenCalled();
        expect(isOwnUpload(made, 'bot1', 'uuid-alice')).toBe(true);
    });

    it('is a new copy for any other link, noted for this Brick and person alone', async () => {
        const { keep } = bridge(copyAt);
        expect(await keep(outside)).toBe(copyAt);
        expect(isOwnUpload(copyAt, 'bot1', 'uuid-alice')).toBe(true);
        expect(isOwnUpload(copyAt, 'bot2', 'uuid-alice')).toBe(false);
        expect(isOwnUpload(copyAt, 'bot1', 'uuid-omar')).toBe(false);
        expect(isOwnUpload(outside, 'bot1', 'uuid-alice')).toBe(false);
    });

    it("does not count a link that was another Brick's or person's upload, or one the uploader refused to copy", async () => {
        const theirs = 'https://cdn.test/2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e.png';
        noteOwnUpload(theirs, 'bot2', 'uuid-omar');
        const { keep, uploadAttachment } = bridge(null);
        expect(await keep(theirs)).toBeNull();
        expect(await keep(theirs, { botId: 'bot2', person: 'uuid-alice' })).toBeNull();
        expect(uploadAttachment).toHaveBeenCalledTimes(2);
        expect(isOwnUpload(theirs, 'bot1', 'uuid-alice')).toBe(false);
        expect(isOwnUpload(theirs, 'bot2', 'uuid-alice')).toBe(false);
    });
});
