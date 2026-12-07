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
import { isIP } from 'node:net';
import { SafeFetchError, SafeFetcher } from './SafeFetch';
import { PictureRefused, makeThumbnail, type Thumbnail } from './ImageThumbnail';

/** The Public Suffix List reader (`psl`). Required with its own small type: the package's types are not found by every project that compiles this file. */
const { parse: parseHost } = require('psl') as { parse: (host: string) => { domain?: string | null } };

/** Engineering limits (not product choices). */
export const PAGE_MAX_BYTES = 1_000_000;
export const PICTURE_MAX_BYTES = 4_000_000;
/** One fetch (page or picture). */
export const FETCH_TIMEOUT_MS = 3_000;
/** Every item's pictures together, when the caller gives no shorter budget (the card reply gives `PICTURE_LOOKUP_BUDGET_MS`, so storing keeps its share of its four seconds). */
export const PICTURES_BUDGET_MS = 4_000;
/** Items looked up at the same time. */
export const PICTURE_CONCURRENCY = 4;

export type PictureMiss =
    | 'no_link'
    | 'private_link'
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

/** Parameter names that carry a one-time or personal key: a link with one is for one person, so the server never opens it (R5). */
const SECRET_PARAMETER =
    /^(?:token|access[-_]?token|id[-_]?token|auth|authorization|sig|signature|key|api[-_]?key|secret|password|passwd|pwd|otp|nonce|code|session|sessionid|sid|jwt|hmac|expires|expiry|x-amz-[a-z-]+|x-goog-[a-z-]+|se|sp|sv|sr|sas|ticket|magic|invite|share|unsubscribe|confirm|verify|reset|email|e-mail|mail|uid|user[-_]?id)$/i;
/** Path words of pages that act on whoever opens them (confirm, unsubscribe, sign in...) or belong to one person. */
const PERSONAL_PATH =
    /(?:^|\/)(?:unsubscribe|optout|opt-out|confirm|verify|activate|reset|invite|magic|oauth|login|log-in|signin|sign-in|signup|auth|account|download|share|s|u|track|click|redirect|r)(?:[/._-]|$)/i;
/** Sites whose links are mostly private shares or personal pages, not product pages. */
const PRIVATE_SITES = new Set([
    'google.com',
    'dropbox.com',
    'box.com',
    'wetransfer.com',
    'we.tl',
    '1drv.ms',
    'live.com',
    'sharepoint.com',
    'icloud.com',
    'zoom.us',
    'slack.com',
    'notion.so',
    'airtable.com',
    'calendly.com',
    'docusign.net',
    'bit.ly',
    't.co',
]);

/** A long mix of letters and numbers that no one would write as words: an identifier or a key. */
function opaque(value: string, length: number): boolean {
    if (value.length < length || !/^[A-Za-z0-9+/=_-]+$/.test(value) || !/\d/.test(value) || !/[a-z]/.test(value) || !/[A-Z]/.test(value)) return false;
    // A page name written as words ("Soundcore-Liberty-4-Wireless-Earbuds-Black") has short parts between its hyphens; a key does not
    const parts = value.split(/[-_]/);
    return !(parts.length > 1 && value.length / parts.length <= 10);
}

/**
 * Whether an address looks like one only its person should open: a key in it, a personal page, a private share site, a long
 * opaque identifier. The server fetches product pages only, so these are skipped (never fetched, not even to look).
 */
export function looksPrivate(address: string, asPicture = false): boolean {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return true;
    }
    if (url.username || url.password || url.port) return true;
    if (PRIVATE_SITES.has(siteOf(url.hostname))) return true;
    for (const [name, value] of url.searchParams) {
        if (SECRET_PARAMETER.test(name) || opaque(value, 24)) return true;
    }
    // A key in the fragment (`#access_token=...`) is a key too
    if (url.hash.length > 1 && /(?:token|key|sig|code|session|secret)=/i.test(url.hash)) return true;
    // A very long query is an identifier of someone, not of a product
    if (url.search.length > 200) return true;
    if (url.pathname.split('/').some((part) => opaque(part, 28))) return true;
    // A picture's address has the folders of a shop's image host in it (`/s/files/...`): the one-letter folders are not personal there
    return PERSONAL_PATH.test(asPicture ? url.pathname.replace(/(?:^|\/)[sur](?=\/)/gi, '/x') : url.pathname);
}

/** Names that mean "not this item's photo". */
const NOT_A_PHOTO = /(?:^|[/_.-])(?:logo|favicon|sprite|icon|banner|placeholder|default[-_]?(?:image|img)|header|hero|social[-_]?share|og[-_]?default|blank|spacer|pixel)(?:[/_.-]|$)/i;

/**
 * The part of a host that is one site's, by the Public Suffix List (its private part too): `shop.lumo-store.example` and
 * `www.lumo-store.example` are the same site, while `alice.github.io` and `bob.github.io` are two. A host the list does not
 * place (an address written as numbers, a bare name) is its own site.
 */
export function siteOf(host: string): string {
    const name = host.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
    // An address written as numbers is its own site: the list would take "1.2.3.4" and "9.9.3.4" for two hosts of the site "3.4"
    if (isIP(name) !== 0) return name;
    const parsed = parseHost(name);
    return typeof parsed.domain === 'string' && parsed.domain ? parsed.domain : name;
}

/** The words of a title that can tell two things apart: letters and numbers, three or more, lower case. */
export function wordsOf(title: string): string[] {
    return [...new Set((title.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 40))];
}

/** Whether a page is about the item: at least half of the item's words (and at least one) are in ONE of the page's titles (matches are never added up across titles). */
export function titleIsAbout(itemTitle: string, pageTitles: string[]): boolean {
    const wanted = wordsOf(itemTitle);
    if (wanted.length === 0) return false;
    return pageTitles.some((title) => {
        const have = new Set(wordsOf(title));
        const shared = wanted.filter((word) => have.has(word)).length;
        return shared >= 1 && shared >= wanted.length / 2;
    });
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
        if (looksPrivate(item.link)) return { miss: 'private_link' };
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
                // Every address is judged before it is requested, a redirect's destination too: a product link that sends
                // on to someone's confirm or sign-in page is never opened (R5)
                allowUrl: (address) => !looksPrivate(address),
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
        // The evidence rule, for the address named on the page and again for the address the picture really came from
        const named = new Set<string>();
        for (const entry of facts.productImages) {
            try {
                named.add(new URL(entry, page.finalUrl).href);
            } catch {
                // an address that is not one names nothing
            }
        }
        const pageSite = siteOf(new URL(page.finalUrl).hostname);
        const evidence = (address: URL): PictureMiss | undefined => {
            if (NOT_A_PHOTO.test(address.pathname)) return 'logo_or_banner';
            // Another site's picture counts only when the page names it again as the product's own (schema.org)
            if (siteOf(address.hostname) !== pageSite && !named.has(address.href)) return 'other_site';
            return undefined;
        };
        const refused = evidence(image);
        if (refused) return { miss: refused };
        const picture = await this.fetcher.fetch(image.href, {
            maxBytes: PICTURE_MAX_BYTES,
            timeoutMs: left(),
            accept: ['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/gif', 'image/webp'],
            // The same rule as for the page, before the picture and each redirect is requested (R5)
            allowUrl: (address) => !looksPrivate(address, true),
        });
        // A picture that was sent on to another address (a redirect) is judged again at the address it came from
        if (picture.finalUrl !== image.href) {
            const arrived = evidence(new URL(picture.finalUrl));
            if (arrived) return { miss: arrived };
        }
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
            timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
        });
        await Promise.race([Promise.all(workers), spent]);
        if (timer) clearTimeout(timer);
        // The answers as they stand at the deadline: anything still in flight is a miss, whatever it answers later
        return results.map((entry) => ({ ...entry }));
    }
}
