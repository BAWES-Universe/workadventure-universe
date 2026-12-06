/**
 * Where a card's pictures come from, and the only way one gets in.
 *
 * The model never gives a picture. For a shortlist item the server opens the item's own `Open` page and takes the page's
 * main photo ONLY when there is evidence that it is that item's photo:
 *   - the page says it is a product page (`og:type` product, `product:` tags, or a schema.org Product),
 *   - the page's own title is about the item (the item's words are in it),
 *   - the picture is not a logo, icon, sprite or banner (by its name, its size and its shape),
 *   - and it sits on the same site as the page, or the page names it again as the product's own picture (schema.org).
 * Otherwise there is no picture and the card shows its tile. Page and picture are fetched with `SafeFetcher` (public
 * addresses only, checked at connect time, every redirect, bounded time and bytes, no credentials), the picture is
 * re-drawn as a small still thumbnail (`ImageThumbnail`), and the whole thing has one time budget: whatever is not ready
 * by then is a tile, and the words are never held longer.
 *
 * Nothing here logs an address, a title or a picture: callers get reason codes and counts.
 */
import * as Sentry from '@sentry/node';
import { parseHTML } from 'linkedom';
import { SafeFetchError, SafeFetcher } from './SafeFetch';
import { PictureRefused, makeThumbnail, type Thumbnail } from './ImageThumbnail';

/** Engineering limits (not product choices). */
export const PAGE_MAX_BYTES = 1_000_000;
export const PICTURE_MAX_BYTES = 4_000_000;
/** One fetch (page or picture), and every item's pictures together: the reply goes out when this is spent, picture or not. */
export const FETCH_TIMEOUT_MS = 3_000;
export const PICTURES_BUDGET_MS = 4_000;
/** Items looked up at the same time. */
export const PICTURE_CONCURRENCY = 4;

export type PictureMiss =
    | 'no_link'
    | 'not_product_page'
    | 'title_mismatch'
    | 'no_image'
    | 'logo_or_banner'
    | 'other_site'
    | 'budget'
    | `page_${string}`
    | `fetch_${string}`
    | `picture_${string}`;

export type PictureResult = { thumbnail: Thumbnail } | { miss: PictureMiss };

/** Names that mean "not this item's photo". */
const NOT_A_PHOTO = /(?:^|[/_.-])(?:logo|favicon|sprite|icon|banner|placeholder|default[-_]?(?:image|img)|header|hero|social[-_]?share|og[-_]?default|blank|spacer|pixel)(?:[/_.-]|$)/i;

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'or', 'ne']);

/** The part of a host that is one site's: `shop.lumo-store.example` and `www.lumo-store.example` are the same site. */
export function siteOf(host: string): string {
    const labels = host.toLowerCase().replace(/\.$/, '').split('.');
    if (labels.length <= 2) return labels.join('.');
    const take = labels[labels.length - 1].length === 2 && SECOND_LEVEL.has(labels[labels.length - 2]) ? 3 : 2;
    return labels.slice(-take).join('.');
}

/** The words of a title that can tell two things apart: letters and numbers, three or more, lower case. */
export function wordsOf(title: string): string[] {
    return [...new Set((title.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 40))];
}

/** Whether a page is about the item: at least half of the item's words (and at least one) are in one of the page's titles. */
export function titleIsAbout(itemTitle: string, pageTitles: string[]): boolean {
    const wanted = wordsOf(itemTitle);
    if (wanted.length === 0) return false;
    const have = new Set(pageTitles.flatMap(wordsOf));
    const shared = wanted.filter((word) => have.has(word)).length;
    return shared >= 1 && shared >= wanted.length / 2;
}

interface PageFacts {
    isProduct: boolean;
    titles: string[];
    ogImage?: string;
    /** The pictures the page's schema.org Product names. */
    productImages: string[];
}

function textOf(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function imagesOf(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.flatMap(imagesOf);
    if (value && typeof value === 'object') return imagesOf((value as { url?: unknown }).url);
    return [];
}

/** The Product nodes of a schema.org block, wherever they sit (a list, a `@graph`). */
function productsIn(node: unknown, found: Record<string, unknown>[] = [], depth = 0): Record<string, unknown>[] {
    if (depth > 6 || !node || typeof node !== 'object') return found;
    if (Array.isArray(node)) {
        for (const entry of node.slice(0, 50)) productsIn(entry, found, depth + 1);
        return found;
    }
    const record = node as Record<string, unknown>;
    const type = record['@type'];
    const types = Array.isArray(type) ? type : [type];
    if (types.some((entry) => typeof entry === 'string' && /^(?:https?:\/\/schema\.org\/)?Product(?:Group)?$/i.test(entry))) found.push(record);
    if (record['@graph']) productsIn(record['@graph'], found, depth + 1);
    return found;
}

/** What a page's own tags say, read without running anything in it. */
export function readPageFacts(html: string): PageFacts {
    const { document } = parseHTML(html);
    const meta = (key: string): string | undefined =>
        textOf(document.querySelector(`meta[property="${key}"], meta[name="${key}"]`)?.getAttribute('content'));
    const titles: string[] = [];
    const push = (title: string | undefined) => title && titles.push(title);
    push(meta('og:title'));
    push(meta('twitter:title'));
    push(textOf(document.querySelector('title')?.textContent));
    const productImages: string[] = [];
    let isProduct = /^(?:og:)?product(?:\.|$)/i.test(meta('og:type') ?? '');
    if (!isProduct) {
        isProduct = Array.from(document.querySelectorAll('meta[property], meta[name]')).some((tag: any) =>
            /^(?:product:|og:price|og:product)/i.test(tag.getAttribute('property') ?? tag.getAttribute('name') ?? '')
        );
    }
    for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 10) as any[]) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(script.textContent ?? '');
        } catch {
            continue;
        }
        for (const product of productsIn(parsed)) {
            isProduct = true;
            push(textOf(product.name));
            productImages.push(...imagesOf(product.image));
        }
    }
    return { isProduct, titles, ogImage: meta('og:image:secure_url') ?? meta('og:image'), productImages };
}

export class CardPictureFinder {
    constructor(private readonly fetcher: SafeFetcher = new SafeFetcher()) {}

    /** One item's picture from its own page, or why there is none. Never throws. */
    async find(item: { title: string; link?: string }, deadline: number): Promise<PictureResult> {
        if (!item.link) return { miss: 'no_link' };
        try {
            // No tracing span or breadcrumb for these requests: their addresses are what a person was shown
            return await Sentry.suppressTracing(() => this.lookUp(item.title, item.link as string, deadline));
        } catch (error) {
            if (error instanceof SafeFetchError) return { miss: `fetch_${error.reason}` };
            if (error instanceof PictureRefused) return { miss: `picture_${error.reason}` };
            return { miss: 'fetch_network' };
        }
    }

    private async lookUp(title: string, link: string, deadline: number): Promise<PictureResult> {
        const left = () => Math.max(1, Math.min(FETCH_TIMEOUT_MS, deadline - Date.now()));
        let page;
        try {
            page = await this.fetcher.fetch(link, {
                maxBytes: PAGE_MAX_BYTES,
                timeoutMs: left(),
                accept: ['text/html', 'application/xhtml+xml'],
                truncate: true,
            });
        } catch (error) {
            if (error instanceof SafeFetchError) return { miss: `page_${error.reason}` };
            throw error;
        }
        const facts = readPageFacts(page.body.toString('utf8'));
        if (!facts.isProduct) return { miss: 'not_product_page' };
        if (!titleIsAbout(title, facts.titles)) return { miss: 'title_mismatch' };
        if (!facts.ogImage) return { miss: 'no_image' };
        let image: URL;
        try {
            image = new URL(facts.ogImage, page.finalUrl);
        } catch {
            return { miss: 'no_image' };
        }
        if (image.protocol !== 'https:' || image.username || image.password) return { miss: 'no_image' };
        if (NOT_A_PHOTO.test(image.pathname)) return { miss: 'logo_or_banner' };
        const pageHost = new URL(page.finalUrl).hostname;
        const sameSite = siteOf(image.hostname) === siteOf(pageHost);
        // Another site's picture counts only when the page names it again as the product's own (schema.org)
        const named = facts.productImages.some((entry) => {
            try {
                return new URL(entry, page.finalUrl).href === image.href;
            } catch {
                return false;
            }
        });
        if (!sameSite && !named) return { miss: 'other_site' };
        const picture = await this.fetcher.fetch(image.href, {
            maxBytes: PICTURE_MAX_BYTES,
            timeoutMs: left(),
            accept: ['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/gif', 'image/webp'],
        });
        return { thumbnail: await makeThumbnail(picture.body, picture.contentType) };
    }

    /**
     * The pictures for a list of items, together, inside one time budget. An item that is not ready when the budget is spent
     * is `budget`. Items are looked up a few at a time. The answers are in the order of `items`.
     */
    async findAll(items: { title: string; link?: string }[], budgetMs = PICTURES_BUDGET_MS): Promise<PictureResult[]> {
        const deadline = Date.now() + budgetMs;
        const results: PictureResult[] = items.map(() => ({ miss: 'budget' as const }));
        let next = 0;
        const worker = async () => {
            while (next < items.length && Date.now() < deadline) {
                const index = next++;
                results[index] = await this.find(items[index], deadline);
            }
        };
        const workers = Array.from({ length: Math.min(PICTURE_CONCURRENCY, items.length) }, worker);
        let timer: NodeJS.Timeout | undefined;
        const spent = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, budgetMs + 250);
        });
        await Promise.race([Promise.all(workers), spent]);
        if (timer) clearTimeout(timer);
        // Anything still in flight when the budget ended is a miss, whatever it answers later
        return results.map((entry) => ({ ...entry }));
    }
}
