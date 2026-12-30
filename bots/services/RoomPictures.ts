/**
 * The picture on a room card. It is a preview picture Orbit names (of the template the room was made from), so it is copied into Universe
 * first, redrawn small like every card picture, and the game never loads it from anywhere else. Words never wait for it: a card goes with
 * the picture when the copy is ready, else with a plain tile, and the copy is made meanwhile for the next one.
 */
import { SafeFetcher } from './SafeFetch';
import { makeThumbnail } from './ImageThumbnail';

/** The longest side of the copy: the card draws it about 300 px wide, so this is twice that. */
export const ROOM_PICTURE_SIDE_PX = 600;
const MAX_BYTES = 4_000_000;
const TIMEOUT_MS = 8_000;
const KEPT = 200;
/** A picture that could not be copied is not tried again for this long. */
export const RETRY_AFTER_MS = 10 * 60_000;

type Upload = (botId: string, data: Buffer, mime: string) => Promise<string>;

export class RoomPictures {
    private readonly copies = new Map<string, string>();
    private readonly working = new Map<string, Promise<void>>();
    private readonly failed = new Map<string, number>();
    private upload?: Upload;

    constructor(
        private readonly fetcher: Pick<SafeFetcher, 'fetch'> = new SafeFetcher(),
        private readonly thumbnail: typeof makeThumbnail = makeThumbnail
    ) {}

    /** The chat server's upload, given by the bridge when it starts. */
    useUploader(upload: Upload): void {
        this.upload = upload;
    }

    /** The copy of this picture on our chat server, if it is made. */
    ready(url: string): string | undefined {
        return this.copies.get(url);
    }

    /** Makes the copy, once. Never throws. */
    warm(botId: string, url: string): Promise<void> {
        const upload = this.upload;
        if (!upload || this.copies.has(url) || Date.now() - (this.failed.get(url) ?? -RETRY_AFTER_MS) < RETRY_AFTER_MS) return Promise.resolve();
        let work = this.working.get(url);
        if (!work) {
            work = this.copy(botId, url, upload).finally(() => this.working.delete(url));
            this.working.set(url, work);
        }
        return work;
    }

    private async copy(botId: string, url: string, upload: Upload): Promise<void> {
        try {
            const picture = await this.fetcher.fetch(url, {
                maxBytes: MAX_BYTES,
                timeoutMs: TIMEOUT_MS,
                accept: ['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/gif', 'image/webp'],
            });
            const small = await this.thumbnail(picture.body, picture.contentType, Date.now() + TIMEOUT_MS, undefined, ROOM_PICTURE_SIDE_PX);
            this.copies.set(url, await upload(botId, small.data, small.mime));
            if (this.copies.size > KEPT) this.copies.delete(this.copies.keys().next().value!);
        } catch (error) {
            // Reason only, never the address
            console.warn('[RoomPictures] A room picture could not be copied:', error instanceof Error ? error.name : 'error');
            this.failed.set(url, Date.now());
            if (this.failed.size > KEPT) this.failed.delete(this.failed.keys().next().value!);
        }
    }
}

export const roomPictures = new RoomPictures();
