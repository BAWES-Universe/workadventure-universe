/**
 * Where a card's pictures come from, and the only way one gets in.
 *
 * The model never gives a picture. For a shortlist item or a compare column the server opens its own page and takes the page's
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
import { SafeFetchError, SafeFetcher, type SafeFetchOptions, type SafeFetchResult } from './SafeFetch';
import { Gate, PictureRefused, makeThumbnail, type Thumbnail } from './ImageThumbnail';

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
/** Page and picture fetches running at once for the WHOLE bot server (every Brick shares them), and how long one waits for a place before its item is a tile. */
export const MAX_CONCURRENT_CARD_FETCHES = 12;
export const CARD_FETCH_QUEUE_WAIT_MS = 1_000;
export const cardFetches = new Gate(MAX_CONCURRENT_CARD_FETCHES);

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

/**
 * Parameter names that carry a one-time or personal key: a link with one is for one person, so the server never opens it (R5). When in doubt a link
 * is refused and its card shows a tile: that is the safe way to be wrong. (The one-letter parameters of a signed link, `se` `sp` `sv` `sr`, are
 * not listed: such a link always has its `sig`, which is.)
 */
const SECRET_PARAMETER =
    /^(?:token|access[-_]?token|id[-_]?token|auth|authorization|sig|signature|key|api[-_]?key|secret|password|passwd|pwd|otp|nonce|code|session|sessionid|sid|jwt|hmac|expires|expiry|x-amz-[a-z-]+|x-goog-[a-z-]+|sas|ticket|magic|invite|share|unsubscribe|confirm|verify|reset|email|e-mail|mail|uid|user[-_]?id)$/i;
/** Path words of pages that act on whoever opens them (confirm, unsubscribe, sign in...) or belong to one person. */
const PERSONAL_PATH = new RegExp(
    // Words that mean a personal page whether or not something follows them after a dash (`/reset-password`, `/confirm_email`)
    '(?:^|/)(?:unsubscribe|optout|opt-out|confirm|verify|activate|reset|invite|magic|oauth|login|log-in|signin|sign-in|signup|auth|account)(?:[/._-]|$)' +
        // Words that are also the start of a product's name (`/track-pants`, `/s-pen`, `/share-bag`, `/r-lamp`): only on their own or before a dot
        '|(?:^|/)(?:download|share|s|u|track|click|redirect|r)(?:[/.]|$)',
    'i'
);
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
    // The path as the shop's server reads it: `%75nsubscribe` is `unsubscribe`. A path that does not decode is refused.
    const path = decodedPath(url.pathname);
    if (path === undefined) return true;
    if (path.split('/').some((part) => opaque(part, 28))) return true;
    // A picture's address has the folders of a shop's image host in it (`/s/files/...`): the one-letter folders are not personal there
    return PERSONAL_PATH.test(asPicture ? path.replace(/(?:^|\/)[sur](?=\/)/gi, '/x') : path);
}

/** A path with its percent-encoded parts decoded (up to three times, for an address encoded twice), or undefined when it does not decode. */
function decodedPath(pathname: string): string | undefined {
    let path = pathname;
    try {
        for (let pass = 0; pass < 3 && /%[0-9a-f]{2}/i.test(path); pass++) path = decodeURIComponent(path);
    } catch {
        return undefined;
    }
    return path;
}

/** Names that mean "not this item's photo". A product can be called `hero` or `pixel` (a phone): those count only as a spacer or a tracking pixel would be named. */
const NOT_A_PHOTO = /(?:^|[/_.-])(?:logo|favicon|sprite|icon|banner|placeholder|default[-_]?(?:image|img)|header|social[-_]?share|og[-_]?default|blank\.(?:gif|png|jpe?g|webp)|spacer|(?:tracking[-_]?|1x1[-_]?)pixel|pixel\.(?:gif|png))(?:[/_.-]|$)/i;

/** An address as the request that is made for it (the part after # is never sent): two addresses with the same request are the same picture. */
function withoutFragment(address: URL): string {
    const copy = new URL(address.href);
    copy.hash = '';
    return copy.href;
}

/**
 * The key an address is compared by: the page itself (address, path and query), the host in lower case, no fragment. Undefined when it is not a web address.
 * Used to say whether a card's link is one the Brick was shown this turn (`linksIn`), and whether a redirect goes to one of those.
 */
export function linkKey(address: string): string | undefined {
    try {
        const url = new URL(address);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
        return `${url.origin}${url.pathname}${url.search}`;
    } catch {
        return undefined;
    }
}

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
    /** Every title the page gives: its own (below) and the name of each schema.org Product on it. */
    titles: string[];
    /** The page's OWN titles (og:title, twitter:title, the title tag), apart from the names of Products it lists. */
    pageTitles: string[];
    ogImage?: string;
    /** The pictures the page's schema.org Product names (all of the Products' together). */
    productImages: string[];
    /** Each schema.org Product with its own name and pictures, kept together. */
    products: { name?: string; images: string[] }[];
}

function textOf(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** The deepest nesting of image values that is read (as for the Product nodes), and the most entries read in one list. */
const IMAGE_DEPTH_LIMIT = 6;
const IMAGE_LIST_LIMIT = 50;
/** The image addresses of a Product's `image` value (an address, a list, an object with a `url`), collected into ONE list: a page can nest them as deep as its size allows. */
function imagesOf(value: unknown, found: string[] = [], depth = 0): string[] {
    if (depth > IMAGE_DEPTH_LIMIT) return found;
    if (typeof value === 'string') found.push(value);
    else if (Array.isArray(value)) for (const entry of value.slice(0, IMAGE_LIST_LIMIT)) imagesOf(entry, found, depth + 1);
    else if (value && typeof value === 'object') imagesOf((value as { url?: unknown }).url, found, depth + 1);
    return found;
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
    const pageTitles = [...titles];
    const productImages: string[] = [];
    const products: { name?: string; images: string[] }[] = [];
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
            const images = imagesOf(product.image);
            productImages.push(...images);
            products.push({ name: textOf(product.name), images });
        }
    }
    return { isProduct, titles, pageTitles, ogImage: meta('og:image:secure_url') ?? meta('og:image'), productImages, products };
}

/**
 * Whether a page request (the first address, or a redirect's destination) stays where the Brick's own lookups pointed: the address itself, another
 * address of its site, or another address the Brick was shown this turn. With no list of what was shown (a lookup made without one) only its own site
 * stays: no list never lets a request go to somewhere nobody showed the Brick.
 */
function redirectStaysSeen(link: string, address: string, seen?: ReadonlySet<string>): boolean {
    try {
        if (siteOf(new URL(address).hostname) === siteOf(new URL(link).hostname)) return true;
    } catch {
        return false;
    }
    const key = linkKey(address);
    return seen !== undefined && key !== undefined && seen.has(key);
}

export class CardPictureFinder {
    constructor(private readonly fetcher: Pick<SafeFetcher, 'fetch'> = new SafeFetcher()) {}

    /** One item's picture from its own page, or why there is none. Never throws. */
    async find(item: { title: string; link?: string; seen?: ReadonlySet<string> }, deadline: number, run: FetchRun = this.directRun()): Promise<PictureResult> {
        if (!item.link) return { miss: 'no_link' };
        if (looksPrivate(item.link)) return { miss: 'private_link' };
        try {
            // No tracing span or breadcrumb for these requests: their addresses are what a person was shown
            return await Sentry.suppressTracing(() => this.lookUp(item.title, item.link as string, deadline, run, item.seen));
        } catch (error) {
            if (error instanceof SafeFetchError) return { miss: `fetch_${error.reason}` };
            if (error instanceof PictureRefused) return { miss: `picture_${error.reason}` };
            return { miss: 'fetch_network' };
        }
    }

    private async lookUp(title: string, link: string, deadline: number, run: FetchRun, seen?: ReadonlySet<string>): Promise<PictureResult> {
        // No stage starts once the time is spent (and a stage never gets more than what is left)
        const remaining = () => deadline - Date.now();
        const left = () => Math.min(FETCH_TIMEOUT_MS, remaining());
        if (remaining() <= 0) return { miss: 'budget' };
        let page;
        try {
            page = await run.fetch(link, {
                maxBytes: PAGE_MAX_BYTES,
                timeoutMs: left(),
                accept: ['text/html', 'application/xhtml+xml'],
                truncate: true,
                // Every address is judged before it is requested, a redirect's destination too: a product link that sends
                // on to someone's confirm or sign-in page is never opened (R5)
                // The address was shown to the Brick, so only where it leads on from there is judged: within its own site, or to another address the Brick was shown
                allowUrl: (address) => !looksPrivate(address) && redirectStaysSeen(link, address, seen),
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
        // The evidence rule, for the address named on the page and again for the address the picture really came from.
        // Another site's picture counts only when the page names it as the picture of a Product that is THIS item (a name and
        // its pictures stay together: another product's picture on the same page proves nothing). A Product without a name
        // counts only when it is the page's one Product.
        const named = new Set<string>();
        const matching = facts.products.filter((entry) =>
            entry.name === undefined ? facts.products.length === 1 : titleIsAbout(title, [entry.name])
        );
        for (const entry of matching.flatMap((own) => own.images)) {
            try {
                named.add(withoutFragment(new URL(entry, page.finalUrl)));
            } catch {
                // an address that is not one names nothing
            }
        }
        const pageSite = siteOf(new URL(page.finalUrl).hostname);
        // A title that only a Product's name matches (the page's own titles are about something else, a recommended lamp on a chair's page) approves
        // a picture only when that Product names it: the page's main photo belongs to the page, not to what it lists. That holds for the address
        // the picture came from after a redirect too (an unlisted photo of the same site is not evidence for the item), so it is part of the evidence
        const productOnly = !titleIsAbout(title, facts.pageTitles);
        const evidence = (address: URL): PictureMiss | undefined => {
            if (NOT_A_PHOTO.test(address.pathname)) return 'logo_or_banner';
            // Another site's picture counts only when the page names it again as the product's own (schema.org)
            if (siteOf(address.hostname) !== pageSite && !named.has(withoutFragment(address))) return 'other_site';
            if (productOnly && !named.has(withoutFragment(address))) return 'title_mismatch';
            return undefined;
        };
        if (productOnly && !named.has(withoutFragment(image))) return { miss: 'title_mismatch' };
        const refused = evidence(image);
        if (refused) return { miss: refused };
        if (remaining() <= 0) return { miss: 'budget' };
        // What this item allows an image's redirects to reach: part of what makes two image fetches the same one
        // JSON, so no address (a comma can be in a path) can run into the next one: only equal policies share
        const policy = JSON.stringify([pageSite, [...named].sort(), productOnly]);
        const picture = await run.fetch(image.href, {
            policy,
            maxBytes: PICTURE_MAX_BYTES,
            timeoutMs: left(),
            accept: ['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/gif', 'image/webp'],
            // The same rules as for the page, before the picture and each redirect is requested (R5): not a personal address,
            // and not a site the page gives no evidence for (a hop is requested, even when its answer is thrown away)
            allowUrl: (address) => {
                if (looksPrivate(address, true)) return false;
                try {
                    return evidence(new URL(address)) === undefined;
                } catch {
                    return false;
                }
            },
        });
        // A picture that was sent on to another address (a redirect) is judged again at the address it came from
        if (picture.finalUrl !== image.href) {
            const arrived = evidence(new URL(picture.finalUrl));
            if (arrived) return { miss: arrived };
        }
        if (remaining() <= 0) return { miss: 'budget' };
        // A decode that waited for a place and finds the time spent does not start (it gives the place back)
        return { thumbnail: await makeThumbnail(picture.body, picture.contentType, deadline, run.signal) };
    }

    /** One fetch through the server-wide places: none free soon is a `busy` miss (a tile), never a longer wait for the words' sake. */
    async gatedFetch(url: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
        // The time of this fetch runs from now: what the wait for a place takes is taken from it, so a place that frees up at the deadline starts nothing
        const until = Date.now() + options.timeoutMs;
        if (!(await cardFetches.acquire(Math.max(0, Math.min(CARD_FETCH_QUEUE_WAIT_MS, options.timeoutMs)), options.signal))) {
            throw new SafeFetchError(options.signal?.aborted ? 'timeout' : 'busy');
        }
        try {
            const timeoutMs = until - Date.now();
            if (options.signal?.aborted || timeoutMs <= 0) throw new SafeFetchError('timeout');
            return await this.fetcher.fetch(url, { ...options, timeoutMs });
        } finally {
            cardFetches.release();
        }
    }

    /** One lookup that has no shared work and no way to be cancelled from outside (a single item). */
    private directRun(): FetchRun {
        return { fetch: (url, { policy: _policy, ...options }) => this.gatedFetch(url, options) };
    }

    /**
     * Looks up the pictures of a list of items, a few at a time, inside ONE time budget, and hands each answer to `onResult` as soon as it
     * is ready (so a picture can be stored while the others are still being looked for). A page or picture address that two items share is
     * fetched once. When the budget is spent, or `signal` is aborted, every fetch still running is cancelled (its connection is closed) and
     * every item not answered by then is a `budget` miss, handed over like any other. Resolves when every answer was handed over (not when the handlers are done with them: a handler that never ends does not hold the lookup, and its own failure is only its item's). Never throws.
     */
    async findEach(
        items: { title: string; link?: string; seen?: ReadonlySet<string> }[],
        budgetMs: number,
        onResult: (index: number, result: PictureResult) => Promise<void> | void,
        signal?: AbortSignal
    ): Promise<void> {
        const deadline = Date.now() + budgetMs;
        const cancel = new AbortController();
        const end = () => cancel.abort();
        if (signal?.aborted) end();
        else signal?.addEventListener('abort', end, { once: true });
        const timer = setTimeout(end, Math.max(0, budgetMs));
        const shared = new Map<string, Promise<SafeFetchResult>>();
        const run: FetchRun = {
            signal: cancel.signal,
            fetch: (url, options) => {
                // The same address asked for as a page and as a picture is two fetches: each has its own accepted types and its own rules for redirects
                const { policy, ...fetchOptions } = options;
                const key = `${options.accept?.join(',') ?? ''} ${policy ?? ''} ${url}`;
                let answer = shared.get(key);
                if (!answer) {
                    answer = this.gatedFetch(url, { ...fetchOptions, signal: cancel.signal });
                    shared.set(key, answer);
                    // A cancelled fetch nobody waits for any more must not become an unhandled rejection
                    answer.catch(() => undefined);
                }
                return answer;
            },
        };
        const answered = new Set<number>();
        const hand = (index: number, result: PictureResult) => {
            if (answered.has(index)) return;
            answered.add(index);
            // An answer handed over that throws at once (not only one that rejects later) loses only its own item: the async wrapper turns both into a rejection that is caught here.
            // What a handler does with it (an upload, say) is the caller's to wait for under the caller's own deadline: this lookup does not wait on it
            void (async () => onResult(index, result))().catch(() => undefined);
        };
        let next = 0;
        const worker = async () => {
            while (next < items.length && !cancel.signal.aborted && Date.now() < deadline) {
                const index = next++;
                const answer = await this.find(items[index], deadline, run);
                // An answer that comes after the budget is a `budget` miss (the end of this run hands it over), as the contract above says
                if (Date.now() < deadline && !cancel.signal.aborted) hand(index, answer);
            }
        };
        try {
            const workers = Array.from({ length: Math.min(PICTURE_CONCURRENCY, items.length) }, worker);
            await Promise.race([Promise.all(workers), new Promise<void>((resolve) => cancel.signal.addEventListener('abort', () => resolve(), { once: true }))]);
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', end);
            // Whatever is still running is cancelled, and every item without an answer is a miss: the answers are as they stand at the end
            cancel.abort();
        }
        items.forEach((_, index) => hand(index, { miss: 'budget' }));
    }

    /**
     * The pictures for a list of items, together, inside one time budget. An item that is not ready when the budget is spent
     * is `budget`. The answers are in the order of `items`.
     */
    async findAll(items: { title: string; link?: string }[], budgetMs = PICTURES_BUDGET_MS): Promise<PictureResult[]> {
        const results: PictureResult[] = items.map(() => ({ miss: 'budget' as const }));
        await this.findEach(items, budgetMs, (index, result) => {
            results[index] = result;
        });
        return results;
    }
}

/** How one item's lookup fetches: directly, or through a run that shares fetches between items and can be cancelled. */
interface FetchRun {
    /** `policy` names the redirect rules of the caller's `allowUrl`: callers with different rules never share one fetch. */
    fetch(url: string, options: SafeFetchOptions & { policy?: string }): Promise<SafeFetchResult>;
    /** Ends when the run ends (its budget spent or the caller gave up): the decoder child ends with it. A single item's lookup has none. */
    signal?: AbortSignal;
}
