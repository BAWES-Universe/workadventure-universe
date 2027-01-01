/**
 * The picture on a room card. It is a preview picture Orbit names (of the template the room was made from), so it is copied into Universe
 * first, redrawn small like every card picture, and the game never loads it from anywhere else. Words never wait for it: a card goes with
 * the picture when the copy is ready, else with a plain tile, and the copy is made meanwhile for the next one.
 */
import { SafeFetcher } from './SafeFetch';
import { makeThumbnail, THUMBNAIL_SIDE_PX } from './ImageThumbnail';
import { CardPictureFinder, FETCH_TIMEOUT_MS, PICTURE_MAX_BYTES } from './CardPictures';
import { PICTURE_LOOKUP_BUDGET_MS, storeBudgetMs, storeWithin } from '../ai/ReplyCards';

const KEPT = 200;
/** A picture that could not be copied is not tried again for this long. */
export const RETRY_AFTER_MS = 10 * 60_000;

type Upload = (botId: string, data: Buffer, mime: string, signal: AbortSignal) => Promise<string>;

export class RoomPictures {
    private readonly copies = new Map<string, string>();
    private readonly working = new Map<string, Promise<void>>();
    private readonly failed = new Map<string, number>();
    private upload?: Upload;

    private readonly finder: CardPictureFinder;

    constructor(
        fetcher: Pick<SafeFetcher, 'fetch'> = new SafeFetcher(),
        private readonly thumbnail: typeof makeThumbnail = makeThumbnail
    ) {
        this.finder = new CardPictureFinder(fetcher);
    }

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
            const started = Date.now();
            const deadline = started + PICTURE_LOOKUP_BUDGET_MS;
            const picture = await this.finder.gatedFetch(url, {
                maxBytes: PICTURE_MAX_BYTES,
                timeoutMs: Math.min(FETCH_TIMEOUT_MS, PICTURE_LOOKUP_BUDGET_MS),
                accept: ['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/gif', 'image/webp'],
            });
            const small = await this.thumbnail(picture.body, picture.contentType, deadline);
            if (![small.width, small.height].every((side) => Number.isInteger(side) && side > 0 && side <= THUMBNAIL_SIDE_PX)) {
                throw new Error('Unexpected room picture size');
            }
            if (Date.now() >= deadline) throw new Error('Room picture expired');
            const copy = await storeWithin((signal) => upload(botId, small.data, small.mime, signal), storeBudgetMs(Date.now() - started));
            if (!copy) throw new Error('Room picture not stored');
            this.copies.set(url, copy);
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
