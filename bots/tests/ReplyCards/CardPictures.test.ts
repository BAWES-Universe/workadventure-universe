import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it, vi } from 'vitest';
import { CARD_FETCH_QUEUE_WAIT_MS, CardPictureFinder, linkKey, MAX_CONCURRENT_CARD_FETCHES, cardFetches, looksPrivate, readPageFacts, siteOf, titleIsAbout, wordsOf } from '../../services/CardPictures';
import { SafeFetchError, type SafeFetcher, type SafeFetchOptions, type SafeFetchResult } from '../../services/SafeFetch';

function png(width = 300, height = 300): Buffer {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.fillStyle = '#336699';
    context.fillRect(0, 0, width, height);
    return canvas.toBuffer('image/png');
}

const PAGE = 'https://lumo-store.example/fold';
const product = (extra = '', title = 'Lumo Fold Lamp | Lumo Store') => `<html><head>
<title>${title}</title>
<meta property="og:type" content="product">
<meta property="og:title" content="${title}">
${extra}
</head><body></body></html>`;

/** A fetcher that answers from a table and records what it was asked. */
function fakeFetcher(table: Record<string, { body: Buffer | string; contentType: string } | SafeFetchError>) {
    const asked: string[] = [];
    const fetcher = {
        async fetch(url: string): Promise<SafeFetchResult> {
            asked.push(url);
            const answer = table[url];
            if (!answer) throw new SafeFetchError('status');
            if (answer instanceof SafeFetchError) throw answer;
            return { body: Buffer.from(answer.body), contentType: answer.contentType, finalUrl: url };
        },
    } as unknown as SafeFetcher;
    return { fetcher, asked };
}
/** Like `fakeFetcher`, and it follows `redirects` by hand the way SafeFetcher does: the caller's address policy is asked before each hop is requested. */
function redirectingFetcher(
    table: Record<string, { body: Buffer | string; contentType: string }>,
    redirects: Record<string, string>
) {
    const asked: string[] = [];
    const fetcher = {
        async fetch(url: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
            let current = url;
            for (let hop = 0; hop < 4; hop++) {
                if (options.allowUrl && !options.allowUrl(current)) throw new SafeFetchError('refused_url');
                asked.push(current);
                if (redirects[current]) {
                    current = redirects[current];
                    continue;
                }
                const answer = table[current];
                if (!answer) throw new SafeFetchError('status');
                return { body: Buffer.from(answer.body), contentType: answer.contentType, finalUrl: current };
            }
            throw new SafeFetchError('too_many_redirects');
        },
    } as unknown as SafeFetcher;
    return { fetcher, asked };
}
const soon = () => Date.now() + 10_000;
const item = { title: 'Lumo Fold Lamp', link: PAGE };

describe('words and sites', () => {
    it('treats a shop and its sub-sites as one site, and a look-alike as another', () => {
        expect(siteOf('shop.lumo-store.example')).toBe('lumo-store.example');
        expect(siteOf('www.lumo-store.example')).toBe('lumo-store.example');
        expect(siteOf('lumo-store.example.evil.example')).toBe('evil.example');
        expect(siteOf('cdn.shop.co.uk')).toBe('shop.co.uk');
        expect(siteOf('localhost')).toBe('localhost');
    });

    it('keeps the independent sites of a shared hosting domain apart (the Public Suffix List, private part too)', () => {
        expect(siteOf('alice.github.io')).toBe('alice.github.io');
        expect(siteOf('bob.github.io')).not.toBe(siteOf('alice.github.io'));
        expect(siteOf('cdn.alice.github.io')).toBe(siteOf('alice.github.io'));
        expect(siteOf('alice.myshopify.com')).not.toBe(siteOf('bob.myshopify.com'));
        // addresses written as numbers are each their own site
        expect(siteOf('1.2.3.4')).not.toBe(siteOf('9.9.3.4'));
        expect(siteOf('1.2.3.4')).toBe('1.2.3.4');
        expect(siteOf('[2001:db8::1]')).not.toBe(siteOf('[2001:db8::2]'));
    });

    it('says a title is about an item when at least half its words are there', () => {
        expect(wordsOf('Lumo Fold Lamp!')).toEqual(['lumo', 'fold', 'lamp']);
        expect(titleIsAbout('Lumo Fold Lamp', ['Lumo Fold Lamp | Lumo Store'])).toBe(true);
        expect(titleIsAbout('Lumo Fold Lamp', ['Fold Lamp'])).toBe(true);
        expect(titleIsAbout('Lumo Fold Lamp', ['Cheap Phone Cases'])).toBe(false);
        expect(titleIsAbout('Lumo Fold Lamp', [])).toBe(false);
        // matches are never added up across titles: each of these has one of three words
        expect(titleIsAbout('Lumo Fold Lamp', ['Lumo Candles', 'Fold Desks'])).toBe(false);
        expect(titleIsAbout('Lumo Fold Lamp', ['Lumo Candles', 'Fold Lamp'])).toBe(true);
        expect(titleIsAbout('A B', ['A B C'])).toBe(false);
        expect(titleIsAbout('مصباح لومو القابل للطي', ['مصباح لومو - المتجر'])).toBe(true);
    });
});

describe('readPageFacts', () => {
    it('reads a product page from og:type, product tags or a schema.org Product', () => {
        expect(readPageFacts(product()).isProduct).toBe(true);
        expect(readPageFacts('<title>x</title><meta property="product:price:amount" content="9">').isProduct).toBe(true);
        expect(
            readPageFacts('<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"Mush","image":["https://x.example/a.jpg"]}]}</script>')
        ).toMatchObject({ isProduct: true, titles: ['Mush'], productImages: ['https://x.example/a.jpg'] });
        expect(readPageFacts('<title>About us</title><meta property="og:type" content="website">').isProduct).toBe(false);
    });

    it('survives broken or hostile tags without running anything', () => {
        expect(readPageFacts('<script type="application/ld+json">{not json</script><title>t</title>').isProduct).toBe(false);
        expect(readPageFacts('').titles).toEqual([]);
    });
});

describe('CardPictureFinder.find', () => {
    it('takes the page photo when it is a product page about the item, on the same site', async () => {
        const { fetcher, asked } = fakeFetcher({
            [PAGE]: { body: product('<meta property="og:image" content="https://cdn.lumo-store.example/lamp-fold.png">'), contentType: 'text/html' },
            'https://cdn.lumo-store.example/lamp-fold.png': { body: png(), contentType: 'image/png' },
        });
        const answer = await new CardPictureFinder(fetcher).find(item, soon());
        expect('thumbnail' in answer && answer.thumbnail.width).toBe(256);
        expect(asked).toEqual([PAGE, 'https://cdn.lumo-store.example/lamp-fold.png']);
    });

    it('has no picture, and fetches nothing, for an item without a link', async () => {
        const { fetcher, asked } = fakeFetcher({});
        expect(await new CardPictureFinder(fetcher).find({ title: 'Lamp' }, soon())).toEqual({ miss: 'no_link' });
        expect(asked).toEqual([]);
    });

    it('never opens a link only one person should open (R5): not even to look', async () => {
        const privateLinks = [
            'https://news.lumo-store.example/unsubscribe?u=1',
            'https://lumo-store.example/confirm/email',
            'https://lumo-store.example/p/lamp?token=abc',
            'https://lumo-store.example/p/lamp?sig=abc123&expires=999',
            'https://lumo-store.example/files/lamp.pdf?X-Amz-Signature=abcdef',
            'https://lumo-store.example/p/lamp#access_token=abc',
            'https://lumo-store.example/s/Ab3dEf9hIj2kLm5nOp8qRs1tUv4wXy',
            'https://drive.google.com/file/d/xyz/view',
            'https://www.dropbox.com/s/abc/lamp.png',
            'https://lumo-store.example/p/lamp?ref=Zx9Qa7Lm2Pw5Rt8Vb3Nc6Hj1Kd4Fg',
            'https://user:pass@lumo-store.example/p/lamp',
            // a key written in the URL-safe alphabet (hyphens and underscores inside it) is still a key
            'https://lumo-store.example/p/lamp?ref=Zx9Qa7Lm2Pw5-Rt8Vb3Nc6Hj1Kd4Fg_Q',
            'https://lumo-store.example/p/Zx9Qa7Lm2Pw5-Rt8Vb3Nc6Hj1Kd4Fg_Q9sT3uV',
        ];
        for (const link of privateLinks) {
            const { fetcher, asked } = fakeFetcher({});
            expect(await new CardPictureFinder(fetcher).find({ title: 'Lamp', link }, soon())).toEqual({ miss: 'private_link' });
            expect(asked).toEqual([]);
        }
    });

    it('reads a path the way the shop reads it: an encoded personal word is still personal (R5), and a path that does not decode is refused', () => {
        for (const link of [
            'https://lumo-store.example/%75nsubscribe/abc',
            'https://lumo-store.example/p/%63onfirm/email',
            'https://lumo-store.example/%2561ccount/settings',
            'https://lumo-store.example/a%2Fconfirm',
            'https://lumo-store.example/p/%E0%A4%A',
        ]) {
            expect(looksPrivate(link), link).toBe(true);
        }
        // ordinary encoded product names stay eligible
        for (const link of [
            'https://lumo-store.example/p/lampe-%C3%A9clair',
            'https://lumo-store.example/p/%D9%85%D8%B5%D8%A8%D8%A7%D8%AD',
            'https://lumo-store.example/p/desk%20lamp',
        ]) {
            expect(looksPrivate(link), link).toBe(false);
        }
        // the shop image host's one-letter folders stay allowed for a picture, encoded or not
        expect(looksPrivate('https://cdn.lumo-store.example/%73/files/lamp.png', true)).toBe(false);
    });

    it('still opens an ordinary product link (words, numbers and a plain query)', () => {
        for (const link of [
            'https://lumo-store.example/products/fold-lamp',
            'https://lumo-store.example/p/fold-lamp-2024?color=white&size=m',
            'https://www.lumo-store.example/en/shop/desk-lamps/mush-mini-lamp.html',
            'https://atelier-home.example/mush?utm_source=brick',
            // a product page named in Title-Case words with a model number is a name, not a key
            'https://shop.example/Soundcore-Liberty-4-NC-Wireless-Noise-Cancelling-Earbuds-Black/dp/B0B1234567',
            'https://shop.example/Anker-Nano-Power-Bank-20000mAh-USB-C-Portable-Charger-Black-2024',
            // a product whose name starts with a personal-page word and a dash is still a product
            'https://shop.example/track-pants',
            'https://shop.example/s-pen',
            'https://shop.example/share-bag',
            'https://shop.example/men/r-lamp-mini',
            'https://shop.example/download-cable_usb',
        ]) {
            expect(looksPrivate(link), link).toBe(false);
        }
    });

    it('still refuses the personal pages those words stand for, on their own, before a dot, or with a longer unambiguous word', () => {
        for (const link of [
            'https://shop.example/track',
            'https://shop.example/track/1',
            'https://shop.example/track.php',
            'https://shop.example/s/abc',
            'https://shop.example/share',
            'https://shop.example/reset-password',
            'https://shop.example/confirm_email',
            'https://shop.example/unsubscribe-me',
        ]) {
            expect(looksPrivate(link), link).toBe(true);
        }
    });

    it('has no picture when the page is not a product page, or is about something else', async () => {
        const og = '<meta property="og:image" content="https://lumo-store.example/p.png">';
        const notProduct = fakeFetcher({ [PAGE]: { body: `<title>Lumo Fold Lamp</title><meta property="og:type" content="website">${og}`, contentType: 'text/html' } });
        expect(await new CardPictureFinder(notProduct.fetcher).find(item, soon())).toEqual({ miss: 'not_product_page' });
        expect(notProduct.asked).toEqual([PAGE]);
        const other = fakeFetcher({ [PAGE]: { body: product(og, 'Garden Hose Reel'), contentType: 'text/html' } });
        expect(await new CardPictureFinder(other.fetcher).find(item, soon())).toEqual({ miss: 'title_mismatch' });
        expect(other.asked).toEqual([PAGE]);
    });

    it('has no picture when the page names none', async () => {
        const { fetcher } = fakeFetcher({ [PAGE]: { body: product(), contentType: 'text/html' } });
        expect(await new CardPictureFinder(fetcher).find(item, soon())).toEqual({ miss: 'no_image' });
    });

    it.each(['logo.png', 'img/Logo-white.png', 'assets/favicon.png', 'banner.jpg', 'static/placeholder.png', 'og-default.png', 'sprite.png'])(
        'does not take %s for a product photo',
        async (name) => {
            const { fetcher, asked } = fakeFetcher({
                [PAGE]: { body: product(`<meta property="og:image" content="https://lumo-store.example/${name}">`), contentType: 'text/html' },
            });
            expect(await new CardPictureFinder(fetcher).find(item, soon())).toEqual({ miss: 'logo_or_banner' });
            expect(asked).toEqual([PAGE]);
        }
    );

    it.each(['lamp-hero.png', 'hero-shot-lamp.png', 'pixel-8-pro.png', 'blank-canvas-lamp.png'])('still takes %s for a product photo: a product can be called that', async (name) => {
        const image = `https://lumo-store.example/${name}`;
        const { fetcher } = fakeFetcher({
            [PAGE]: { body: product(`<meta property="og:image" content="${image}">`), contentType: 'text/html' },
            [image]: { body: png(), contentType: 'image/png' },
        });
        expect('thumbnail' in (await new CardPictureFinder(fetcher).find(item, soon()))).toBe(true);
    });

    it.each(['pixel.gif', 'img/tracking-pixel.png', 'blank.gif', '1x1-pixel.png', 'spacer.gif'])('still does not take %s for a product photo', async (name) => {
        const { fetcher } = fakeFetcher({
            [PAGE]: { body: product(`<meta property="og:image" content="https://lumo-store.example/${name}">`), contentType: 'text/html' },
        });
        expect(await new CardPictureFinder(fetcher).find(item, soon())).toEqual({ miss: 'logo_or_banner' });
    });

    it('does not refuse a link for the one-letter parameters of a search result, but still refuses a signed link by its signature', () => {
        expect(looksPrivate('https://shop.example/search?sr=1&sp=price&sv=2&se=1')).toBe(false);
        expect(looksPrivate('https://shop.example/file?sv=2024&se=2026&sp=r&sr=b&sig=abc')).toBe(true);
    });

    it('does not take a picture from another site unless the page names it as the product picture', async () => {
        const away = '<meta property="og:image" content="https://pics.other.example/lamp.png">';
        const plain = fakeFetcher({ [PAGE]: { body: product(away), contentType: 'text/html' } });
        expect(await new CardPictureFinder(plain.fetcher).find(item, soon())).toEqual({ miss: 'other_site' });
        expect(plain.asked).toEqual([PAGE]);

        const ld = `<script type="application/ld+json">{"@type":"Product","name":"Lumo Fold Lamp","image":"https://pics.other.example/lamp.png"}</script>`;
        const named = fakeFetcher({
            [PAGE]: { body: product(away + ld), contentType: 'text/html' },
            'https://pics.other.example/lamp.png': { body: png(), contentType: 'image/png' },
        });
        expect('thumbnail' in (await new CardPictureFinder(named.fetcher).find(item, soon()))).toBe(true);
    });

    it('compares the request, not the address with its # part: og:image with a fragment and the Product without one are the same picture', async () => {
        const away = '<meta property="og:image" content="https://pics.other.example/lamp.png#gallery">';
        const ld = `<script type="application/ld+json">{"@type":"Product","name":"Lumo Fold Lamp","image":"https://pics.other.example/lamp.png"}</script>`;
        const named = fakeFetcher({
            [PAGE]: { body: product(away + ld), contentType: 'text/html' },
            'https://pics.other.example/lamp.png#gallery': { body: png(), contentType: 'image/png' },
            'https://pics.other.example/lamp.png': { body: png(), contentType: 'image/png' },
        });
        expect('thumbnail' in (await new CardPictureFinder(named.fetcher).find(item, soon()))).toBe(true);
        // and the other way round
        const reversed = fakeFetcher({
            [PAGE]: {
                body: product(
                    '<meta property="og:image" content="https://pics.other.example/lamp.png">' +
                        ld.replace('lamp.png', 'lamp.png#fromproduct')
                ),
                contentType: 'text/html',
            },
            'https://pics.other.example/lamp.png': { body: png(), contentType: 'image/png' },
        });
        expect('thumbnail' in (await new CardPictureFinder(reversed.fetcher).find(item, soon()))).toBe(true);
        // a fragment does not make another picture the product's own
        const other = fakeFetcher({
            [PAGE]: { body: product('<meta property="og:image" content="https://pics.other.example/chair.png#lamp.png">' + ld), contentType: 'text/html' },
            'https://pics.other.example/chair.png#lamp.png': { body: png(), contentType: 'image/png' },
        });
        expect(await new CardPictureFinder(other.fetcher).find(item, soon())).toEqual({ miss: 'other_site' });
    });

    it('a handler that never ends does not hold the lookup: it settles once every answer was handed over', async () => {
        const finder = new CardPictureFinder(fakeFetcher({}).fetcher);
        vi.spyOn(finder, 'find').mockResolvedValue({ miss: 'no_image' as const } as never);
        const handed: number[] = [];
        const started = Date.now();
        await finder.findEach([{ title: 'Lamp one', link: PAGE }, { title: 'Lamp two', link: PAGE }], 5_000, (index) => {
            handed.push(index);
            return new Promise<void>(() => undefined);
        });
        expect(handed.sort()).toEqual([0, 1]);
        expect(Date.now() - started).toBeLessThan(1_000);
    });

    it("takes another site's picture only from the Product that is this item (a name and its pictures stay together)", async () => {
        const away = '<meta property="og:image" content="https://pics.other.example/chair.png">';
        const both =
            '<script type="application/ld+json">[' +
            '{"@type":"Product","name":"Lumo Fold Lamp","image":"https://pics.other.example/lamp.png"},' +
            '{"@type":"Product","name":"Oslo Recliner Chair","image":"https://pics.other.example/chair.png"}]</script>';
        const wrong = fakeFetcher({
            [PAGE]: { body: product(away + both), contentType: 'text/html' },
            'https://pics.other.example/chair.png': { body: png(), contentType: 'image/png' },
        });
        // the page names the chair's picture as the chair's own: it is not this lamp's
        expect(await new CardPictureFinder(wrong.fetcher).find(item, soon())).toEqual({ miss: 'other_site' });
        expect(wrong.asked).toEqual([PAGE]);

        const own = '<meta property="og:image" content="https://pics.other.example/lamp.png">';
        const right = fakeFetcher({
            [PAGE]: { body: product(own + both), contentType: 'text/html' },
            'https://pics.other.example/lamp.png': { body: png(), contentType: 'image/png' },
        });
        expect('thumbnail' in (await new CardPictureFinder(right.fetcher).find(item, soon()))).toBe(true);
    });

    it('does not take a picture over plain http or with a sign-in part', async () => {
        for (const address of ['http://lumo-store.example/p.png', 'https://u:p@lumo-store.example/p.png']) {
            const { fetcher, asked } = fakeFetcher({
                [PAGE]: { body: product(`<meta property="og:image" content="${address}">`), contentType: 'text/html' },
            });
            expect(await new CardPictureFinder(fetcher).find(item, soon())).toEqual({ miss: 'no_image' });
            expect(asked).toEqual([PAGE]);
        }
    });

    it('turns a refused fetch or a refused picture into a reason, never an error', async () => {
        const down = fakeFetcher({ [PAGE]: new SafeFetchError('private_address') });
        expect(await new CardPictureFinder(down.fetcher).find(item, soon())).toEqual({ miss: 'page_private_address' });

        const og = '<meta property="og:image" content="https://lumo-store.example/p.png">';
        const gone = fakeFetcher({
            [PAGE]: { body: product(og), contentType: 'text/html' },
            'https://lumo-store.example/p.png': new SafeFetchError('timeout'),
        });
        expect(await new CardPictureFinder(gone.fetcher).find(item, soon())).toEqual({ miss: 'fetch_timeout' });

        const tiny = fakeFetcher({
            [PAGE]: { body: product(og), contentType: 'text/html' },
            'https://lumo-store.example/p.png': { body: png(50, 50), contentType: 'image/png' },
        });
        expect(await new CardPictureFinder(tiny.fetcher).find(item, soon())).toEqual({ miss: 'picture_too_small' });

        const lying = fakeFetcher({
            [PAGE]: { body: product(og), contentType: 'text/html' },
            'https://lumo-store.example/p.png': { body: '<svg/>', contentType: 'image/png' },
        });
        expect(await new CardPictureFinder(lying.fetcher).find(item, soon())).toEqual({ miss: 'picture_unsupported_type' });
    });
});

describe('CardPictureFinder: redirects', () => {
    const og = (address: string) => `<meta property="og:image" content="${address}">`;

    it('never opens a personal page a product link sends on to (R5): it is refused before it is requested', async () => {
        const { fetcher, asked } = redirectingFetcher({}, { [PAGE]: 'https://lumo-store.example/confirm?token=abc' });
        expect(await new CardPictureFinder(fetcher).find(item, soon())).toEqual({ miss: 'page_refused_url' });
        expect(asked).toEqual([PAGE]);
    });

    it('still follows a redirect to an ordinary product page', async () => {
        const target = 'https://lumo-store.example/products/fold-lamp';
        const { fetcher, asked } = redirectingFetcher(
            {
                [target]: { body: product(og('https://lumo-store.example/lamp-fold.png')), contentType: 'text/html' },
                'https://lumo-store.example/lamp-fold.png': { body: png(), contentType: 'image/png' },
            },
            { [PAGE]: target }
        );
        expect('thumbnail' in (await new CardPictureFinder(fetcher).find(item, soon()))).toBe(true);
        expect(asked[0]).toBe(PAGE);
    });

    it('a page the Brick was shown may send on within its own site, or to another address the Brick was shown, and nowhere else (A2)', async () => {
        const html = { body: product(og('https://lumo-store.example/lamp-fold.png')), contentType: 'text/html' };
        const png1 = { body: png(), contentType: 'image/png' };
        const seen = new Set([linkKey(PAGE)!, linkKey('https://other-shop.example/lamp')!]);
        const run = async (target: string, shown: ReadonlySet<string> | null = seen) => {
            const { fetcher, asked } = redirectingFetcher(
                { [target]: html, 'https://lumo-store.example/lamp-fold.png': png1 },
                { [PAGE]: target }
            );
            const answer = await new CardPictureFinder(fetcher).find({ ...item, seen: shown ?? undefined }, soon());
            return { answer, asked };
        };
        // its own site (another host of it too), and a page the Brick was also shown
        expect('thumbnail' in (await run('https://lumo-store.example/products/fold-lamp')).answer).toBe(true);
        expect('thumbnail' in (await run('https://www.lumo-store.example/products/fold-lamp')).answer).toBe(true);
        expect((await run('https://other-shop.example/lamp')).asked[1]).toBe('https://other-shop.example/lamp');
        // a public address nobody showed the Brick is never requested, and neither is another page of a site that was not shown
        for (const target of ['https://stranger.example/lamp', 'https://other-shop.example/other-page', 'https://lumo-store.example.evil.example/lamp']) {
            const { answer, asked } = await run(target);
            expect(answer, target).toEqual({ miss: 'page_refused_url' });
            expect(asked, target).toEqual([PAGE]);
        }
        // a lookup made with no list of what was shown (a direct use of the finder) keeps to its own site and never goes where nobody showed the Brick
        expect('thumbnail' in (await run('https://lumo-store.example/products/fold-lamp', null)).answer).toBe(true);
        for (const target of ['https://stranger.example/lamp', 'https://other-shop.example/lamp']) {
            const { answer, asked } = await run(target, null);
            expect(answer, target).toEqual({ miss: 'page_refused_url' });
            expect(asked, target).toEqual([PAGE]);
        }
    });

    it('judges a picture again at each address it is sent on to: a redirect to another site, or to a logo, is never requested', async () => {
        const page = { [PAGE]: { body: product(og('https://lumo-store.example/lamp-fold.png')), contentType: 'text/html' } };
        const away = redirectingFetcher(
            { ...page, 'https://pics.other.example/x.png': { body: png(), contentType: 'image/png' } },
            { 'https://lumo-store.example/lamp-fold.png': 'https://pics.other.example/x.png' }
        );
        expect(await new CardPictureFinder(away.fetcher).find(item, soon())).toEqual({ miss: 'fetch_refused_url' });
        expect(away.asked).not.toContain('https://pics.other.example/x.png');

        const logo = redirectingFetcher(
            { ...page, 'https://lumo-store.example/img/logo.png': { body: png(), contentType: 'image/png' } },
            { 'https://lumo-store.example/lamp-fold.png': 'https://lumo-store.example/img/logo.png' }
        );
        expect(await new CardPictureFinder(logo.fetcher).find(item, soon())).toEqual({ miss: 'fetch_refused_url' });
        expect(logo.asked).not.toContain('https://lumo-store.example/img/logo.png');

        // the page's own schema.org product picture may live on another site, and is still accepted at that address
        const ld = `<script type="application/ld+json">{"@type":"Product","name":"Lumo Fold Lamp","image":"https://pics.other.example/x.png"}</script>`;
        const named = redirectingFetcher(
            { [PAGE]: { body: product(og('https://lumo-store.example/lamp-fold.png') + ld), contentType: 'text/html' }, 'https://pics.other.example/x.png': { body: png(), contentType: 'image/png' } },
            { 'https://lumo-store.example/lamp-fold.png': 'https://pics.other.example/x.png' }
        );
        expect('thumbnail' in (await new CardPictureFinder(named.fetcher).find(item, soon()))).toBe(true);
    });

    it('never requests a personal page a picture address sends on to, nor a picture address with a key in it (R5)', async () => {
        const page = { [PAGE]: { body: product(og('https://lumo-store.example/lamp-fold.png')), contentType: 'text/html' } };
        const sendsOn = redirectingFetcher(page, { 'https://lumo-store.example/lamp-fold.png': 'https://lumo-store.example/confirm?token=abc' });
        expect(await new CardPictureFinder(sendsOn.fetcher).find(item, soon())).toEqual({ miss: 'fetch_refused_url' });
        expect(sendsOn.asked).toEqual([PAGE, 'https://lumo-store.example/lamp-fold.png']);

        const keyed = redirectingFetcher(
            { [PAGE]: { body: product(og('https://lumo-store.example/lamp-fold.png?token=abc')), contentType: 'text/html' } },
            {}
        );
        expect(await new CardPictureFinder(keyed.fetcher).find(item, soon())).toEqual({ miss: 'fetch_refused_url' });
        expect(keyed.asked).toEqual([PAGE]);
    });

    it('still takes a picture from a shop image host whose folders are one letter (/s/files/...)', async () => {
        const shopify = 'https://lumo-store.example/s/files/1/lamp-fold.png';
        const { fetcher } = redirectingFetcher(
            { [PAGE]: { body: product(og(shopify)), contentType: 'text/html' }, [shopify]: { body: png(), contentType: 'image/png' } },
            {}
        );
        expect('thumbnail' in (await new CardPictureFinder(fetcher).find(item, soon()))).toBe(true);
        // ...while the same folders are still a personal page for a PAGE address
        expect(looksPrivate('https://lumo-store.example/s/files/1/lamp')).toBe(true);
    });

    it('does not take a picture across two tenants of one hosting domain', async () => {
        const page = 'https://alice.github.io/lamp';
        const { fetcher, asked } = fakeFetcher({
            [page]: { body: product(og('https://bob.github.io/lamp.png')), contentType: 'text/html' },
            'https://bob.github.io/lamp.png': { body: png(), contentType: 'image/png' },
        });
        expect(await new CardPictureFinder(fetcher).find({ title: 'Lumo Fold Lamp', link: page }, soon())).toEqual({ miss: 'other_site' });
        expect(asked).toEqual([page]);
    });
});

describe('CardPictureFinder: no new stage after the deadline', () => {
    it('starts no picture request when the page arrived after the deadline', async () => {
        const deadline = Date.now() + 80;
        const asked: string[] = [];
        const fetcher = {
            async fetch(url: string): Promise<SafeFetchResult> {
                asked.push(url);
                if (url === PAGE) {
                    // the page comes just before the deadline and its parsing is done after it
                    await new Promise((resolve) => setTimeout(resolve, 120));
                    return { body: Buffer.from(product('<meta property="og:image" content="https://lumo-store.example/p.png">')), contentType: 'text/html', finalUrl: PAGE };
                }
                return { body: png(), contentType: 'image/png', finalUrl: url };
            },
        } as unknown as SafeFetcher;
        expect(await new CardPictureFinder(fetcher).find(item, deadline)).toEqual({ miss: 'budget' });
        expect(asked).toEqual([PAGE]);
    });

    it('starts nothing at all when the deadline has already passed', async () => {
        const { fetcher, asked } = fakeFetcher({});
        expect(await new CardPictureFinder(fetcher).find(item, Date.now() - 1)).toEqual({ miss: 'budget' });
        expect(asked).toEqual([]);
    });
});

describe('CardPictureFinder.findAll', () => {
    it('answers in the order of the items, looking up several at a time', async () => {
        const table: Record<string, { body: Buffer | string; contentType: string }> = {};
        const items = [1, 2, 3, 4, 5, 6].map((n) => {
            const page = `https://shop${n}.example/p`;
            table[page] = { body: product(`<meta property="og:image" content="https://shop${n}.example/p${n}.png">`, `Lamp ${n} Deluxe`), contentType: 'text/html' };
            table[`https://shop${n}.example/p${n}.png`] = { body: png(400, 250 + n * 20), contentType: 'image/png' };
            return { title: `Lamp ${n} Deluxe`, link: n === 3 ? undefined : page };
        });
        const { fetcher } = fakeFetcher(table);
        const answers = await new CardPictureFinder(fetcher).findAll(items);
        expect(answers.map((entry) => ('thumbnail' in entry ? entry.thumbnail.height : (entry as { miss: string }).miss))).toEqual([1, 2, 3, 4, 5, 6].map((n) => (n === 3 ? 'no_link' : Math.round((250 + n * 20) * 0.64))));
    });

    it('stops waiting when the budget is spent: what is not ready is a miss, and the words are not held', async () => {
        // A fetch that ends only when it is told to (the budget closes it), as a real one does: its place is given back
        const slow = {
            fetch: (_url: string, options: SafeFetchOptions) =>
                new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new SafeFetchError('timeout')), { once: true })),
        } as unknown as SafeFetcher;
        const started = Date.now();
        const answers = await new CardPictureFinder(slow).findAll([{ title: 'Lamp one', link: PAGE }, { title: 'Lamp two', link: PAGE }], 300);
        expect(Date.now() - started).toBeLessThan(1500);
        expect(answers).toEqual([{ miss: 'budget' }, { miss: 'budget' }]);
    });

    it('ends the wait at the deadline itself, not later, and a late answer changes nothing', async () => {
        vi.useFakeTimers();
        try {
            const late = {
                fetch: () => new Promise((_resolve, reject) => setTimeout(() => reject(new SafeFetchError('status')), 700)),
            } as unknown as SafeFetcher;
            let answers: unknown;
            const pending = new CardPictureFinder(late).findAll([{ title: 'Lamp one', link: PAGE }], 200).then((value) => {
                answers = value;
            });
            // still waiting a moment before the deadline, answered at the deadline
            await vi.advanceTimersByTimeAsync(199);
            expect(answers).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            await pending;
            expect(answers).toEqual([{ miss: 'budget' }]);
            // the late rejection (at 700 ms) cannot change what was returned
            await vi.advanceTimersByTimeAsync(600);
            expect(answers).toEqual([{ miss: 'budget' }]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('answers an empty list at once', async () => {
        expect(await new CardPictureFinder(fakeFetcher({}).fetcher).findAll([])).toEqual([]);
    });
});

describe('CardPictureFinder: the fetches of one reply and of the whole server', () => {
    it('keeps an address asked for as a page and the same address asked for as a picture apart (their types and rules differ)', async () => {
        const X = 'https://shop.example/x';
        const asked: Array<{ url: string; accept: string }> = [];
        const fetcher = {
            async fetch(url: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
                const accept = (options.accept ?? []).join(',');
                asked.push({ url, accept });
                if (url === X && accept.includes('text/html')) {
                    return { body: Buffer.from(product('<meta property="og:image" content="https://shop.example/a.png">', 'Lamp Alpha Deluxe')), contentType: 'text/html', finalUrl: url };
                }
                if (url === 'https://shop.example/b') {
                    return { body: Buffer.from(product(`<meta property="og:image" content="${X}">`, 'Lamp Beta Deluxe')), contentType: 'text/html', finalUrl: url };
                }
                if (url === X) return { body: png(400, 300), contentType: 'image/png', finalUrl: url };
                if (url === 'https://shop.example/a.png') return { body: png(400, 250), contentType: 'image/png', finalUrl: url };
                throw new SafeFetchError('status');
            },
        } as unknown as SafeFetcher;
        const answers = await new CardPictureFinder(fetcher).findAll([
            { title: 'Lamp Alpha Deluxe', link: X },
            { title: 'Lamp Beta Deluxe', link: 'https://shop.example/b' },
        ]);
        expect(answers.map((entry) => 'thumbnail' in entry)).toEqual([true, true]);
        // X was fetched twice: once as a page for the first item, once as a picture for the second
        expect(asked.filter((entry) => entry.url === X).map((entry) => entry.accept.includes('image/png'))).toEqual(expect.arrayContaining([true, false]));
        expect(asked.filter((entry) => entry.url === X)).toHaveLength(2);
    });

    it('fetches an address that two items share as the same kind only once', async () => {
        const table: Record<string, { body: Buffer | string; contentType: string }> = {
            [PAGE]: { body: product('<meta property="og:image" content="https://lumo-store.example/p.png">', 'Lumo Fold Lamp'), contentType: 'text/html' },
            'https://lumo-store.example/p.png': { body: png(400, 300), contentType: 'image/png' },
        };
        const { fetcher, asked } = fakeFetcher(table);
        await new CardPictureFinder(fetcher).findAll([
            { title: 'Lumo Fold Lamp', link: PAGE },
            { title: 'Lumo Fold Lamp', link: PAGE },
        ]);
        expect(asked.filter((url) => url === PAGE)).toHaveLength(1);
    });

    it('runs no more page and picture fetches at once than the whole server allows, however many replies are looking', async () => {
        let running = 0;
        let most = 0;
        const slow = {
            async fetch(): Promise<SafeFetchResult> {
                running++;
                most = Math.max(most, running);
                await new Promise((resolve) => setTimeout(resolve, 15));
                running--;
                throw new SafeFetchError('status');
            },
        } as unknown as SafeFetcher;
        const reply = (n: number) =>
            new CardPictureFinder(slow).findAll([1, 2, 3, 4, 5, 6, 7, 8].map((m) => ({ title: `Lamp ${n} ${m}`, link: `https://shop${n}-${m}.example/p` })), 4000);
        await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(reply));
        expect(most).toBeGreaterThan(4);
        expect(most).toBeLessThanOrEqual(MAX_CONCURRENT_CARD_FETCHES);
    });

    it('an item that finds no place free soon is a tile (busy), and the place is given back when a fetch ends', async () => {
        // Only the places this test really took are given back (a place another test still holds is never freed here)
        let taken = 0;
        for (let place = 0; place < MAX_CONCURRENT_CARD_FETCHES; place++) {
            if (await cardFetches.acquire(0)) taken++;
        }
        expect(taken).toBe(MAX_CONCURRENT_CARD_FETCHES);
        try {
            const { fetcher, asked } = fakeFetcher({});
            const started = Date.now();
            const answers = await new CardPictureFinder(fetcher).findAll([{ title: 'Lamp one', link: PAGE }], 4000);
            expect(answers).toEqual([{ miss: 'page_busy' }]);
            expect(asked).toEqual([]);
            expect(Date.now() - started).toBeLessThan(CARD_FETCH_QUEUE_WAIT_MS + 800);
        } finally {
            for (let place = 0; place < taken; place++) cardFetches.release();
        }
        // Free again: the same item is looked for
        const { fetcher, asked } = fakeFetcher({});
        await new CardPictureFinder(fetcher).findAll([{ title: 'Lamp one', link: PAGE }], 4000);
        expect(asked).toEqual([PAGE]);
    });

    it('does not give a page\'s main photo to an item that only a listed Product\'s name matches', async () => {
        // A chair\'s page that also lists a lamp: the lamp\'s name is in the page, the chair\'s photo is not the lamp\'s
        const chair = 'https://lumo-store.example/chair.png';
        const lamp = 'https://lumo-store.example/lamp.png';
        const listing = (own: string) =>
            product(
                `<meta property="og:image" content="${chair}"><script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Lumo Fold Lamp', image: own })}</script>`,
                'Oak Dining Chair'
            );
        const table = (own: string) => ({
            [PAGE]: { body: listing(own), contentType: 'text/html' },
            [chair]: { body: png(400, 300), contentType: 'image/png' },
        });
        const recommended = fakeFetcher(table(lamp));
        expect(await new CardPictureFinder(recommended.fetcher).find(item, soon())).toEqual({ miss: 'title_mismatch' });
        // the photo was never even asked for
        expect(recommended.asked).toEqual([PAGE]);
        // when the Product itself names that photo, it is its picture
        const named = fakeFetcher(table(chair));
        expect(await new CardPictureFinder(named.fetcher).find(item, soon())).toHaveProperty('thumbnail');
    });

    it('does not let one item\'s refused redirect decide for another item that names the same picture', async () => {
        const x = 'https://lumo-store.example/x.png';
        const y = 'https://cdn.other.example/y.png';
        const pageA = 'https://lumo-store.example/a';
        const pageB = 'https://lumo-store.example/b';
        const ld = (name: string) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name, image: [x, y] })}</script>`;
        const { fetcher } = redirectingFetcher(
            {
                [pageA]: { body: product(`<meta property="og:image" content="${x}">`, 'Alpha Lamp'), contentType: 'text/html' },
                [pageB]: { body: product(`<meta property="og:image" content="${x}">${ld('Beta Lamp')}`, 'Beta Lamp'), contentType: 'text/html' },
                [y]: { body: png(400, 300), contentType: 'image/png' },
            },
            { [x]: y }
        );
        const answers = await new CardPictureFinder(fetcher).findAll(
            [
                { title: 'Alpha Lamp', link: pageA },
                { title: 'Beta Lamp', link: pageB },
            ],
            4000
        );
        // A\'s page does not name the other site\'s picture: refused. B\'s page does: its own rules decide, not A\'s answer
        expect(answers[0]).toEqual({ miss: 'fetch_refused_url' });
        expect(answers[1]).toHaveProperty('thumbnail');
    });

    it('does not share an image fetch between two named-picture sets that differ only by a comma in an address', async () => {
        const x = 'https://cdn.other.example/a.png';
        const p = 'https://cdn.other.example/y.png';
        const q = 'https://z.other.example/z.png';
        const pageA = 'https://lumo-store.example/a';
        const pageB = 'https://lumo-store.example/b';
        const ld = (name: string, images: string[]) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name, image: images })}</script>`;
        const { fetcher } = redirectingFetcher(
            {
                // item A names [X, P, Q]; item B names [X, "P,Q"]: the sets joined with commas read the same
                [pageA]: { body: product(`<meta property="og:image" content="${x}">${ld('Alpha Lamp', [x, p, q])}`, 'Alpha Lamp'), contentType: 'text/html' },
                [pageB]: { body: product(`<meta property="og:image" content="${x}">${ld('Beta Lamp', [x, `${p},${q}`])}`, 'Beta Lamp'), contentType: 'text/html' },
                [p]: { body: png(400, 300), contentType: 'image/png' },
            },
            { [x]: p }
        );
        const answers = await new CardPictureFinder(fetcher).findAll(
            [
                { title: 'Beta Lamp', link: pageB },
                { title: 'Alpha Lamp', link: pageA },
            ],
            4000
        );
        // B's own set does not name P: refused. A's does: its own rules decide, not B's answer
        expect(answers[0]).toEqual({ miss: 'fetch_refused_url' });
        expect(answers[1]).toHaveProperty('thumbnail');
    });
});

describe('CardPictureFinder: CodeRabbit review of 19 Dec', () => {
    const og = (address: string) => `<meta property="og:image" content="${address}">`;
    const ld = (own: string) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Lumo Fold Lamp', image: own })}</script>`;

    it('keeps the Product-image requirement after a redirect: an unlisted photo of the same site is no evidence for an item only a Product matches', async () => {
        const listed = 'https://lumo-store.example/lamp.png';
        const unlisted = 'https://lumo-store.example/chair-large.png';
        // the page is about a chair, a lamp is listed on it with its own picture; that picture's address sends on to another photo of the shop
        const page = product(og(listed) + ld(listed), 'Oak Dining Chair');
        const sent = redirectingFetcher(
            { [PAGE]: { body: page, contentType: 'text/html' }, [unlisted]: { body: png(), contentType: 'image/png' } },
            { [listed]: unlisted }
        );
        expect(await new CardPictureFinder(sent.fetcher).find(item, soon())).toEqual({ miss: 'fetch_refused_url' });
        expect(sent.asked).not.toContain(unlisted);
        // the listed picture itself, with no redirect, is still the item's picture
        const direct = redirectingFetcher({ [PAGE]: { body: page, contentType: 'text/html' }, [listed]: { body: png(), contentType: 'image/png' } }, {});
        expect(await new CardPictureFinder(direct.fetcher).find(item, soon())).toHaveProperty('thumbnail');
        // a page whose own title matches keeps its ordinary same-site photo redirects
        const own = redirectingFetcher(
            { [PAGE]: { body: product(og('https://lumo-store.example/p.png')), contentType: 'text/html' }, [unlisted]: { body: png(), contentType: 'image/png' } },
            { 'https://lumo-store.example/p.png': unlisted }
        );
        expect(await new CardPictureFinder(own.fetcher).find(item, soon())).toHaveProperty('thumbnail');
    });

    it('reads nested Product pictures in bounded time and bounded depth, and keeps strings and { url } entries', () => {
        // a page can nest an image list as deep as its size allows: only six levels are read, and only 50 entries of a list
        const depth = 2000;
        const nested = '["https://x.example/leaf.jpg",'.repeat(depth) + '"https://x.example/too-deep.jpg"' + ']'.repeat(depth);
        const started = Date.now();
        const facts = readPageFacts(`<script type="application/ld+json">{"@type":"Product","name":"Lamp","image":${nested}}</script>`);
        expect(Date.now() - started).toBeLessThan(1000);
        expect(facts.productImages).not.toContain('https://x.example/too-deep.jpg');
        const plain = readPageFacts(
            `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Lamp', image: ['https://x.example/a.jpg', { url: 'https://x.example/b.jpg' }, 'https://x.example/c.jpg'] })}</script>`
        );
        expect(plain.productImages).toEqual(['https://x.example/a.jpg', 'https://x.example/b.jpg', 'https://x.example/c.jpg']);
        const wide = readPageFacts(
            `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'Lamp', image: Array.from({ length: 500 }, (_, n) => `https://x.example/${n}.jpg`) })}</script>`
        );
        expect(wide.productImages.length).toBeLessThanOrEqual(50);
    });

    it('charges the wait for a place against the fetch: a place that frees up at the deadline starts nothing, and an earlier one gets only what is left', async () => {
        const held: number[] = [];
        for (let place = 0; place < MAX_CONCURRENT_CARD_FETCHES; place++) if (await cardFetches.acquire(0)) held.push(place);
        expect(held).toHaveLength(MAX_CONCURRENT_CARD_FETCHES);
        const seenTimeouts: number[] = [];
        const fetcher = {
            async fetch(url: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
                seenTimeouts.push(options.timeoutMs);
                return { body: Buffer.from(product()), contentType: 'text/html', finalUrl: url };
            },
        } as unknown as SafeFetcher;
        try {
            // a place frees up 400 ms into a 600 ms budget: the page fetch gets at most the 200 ms left, not a fresh 600
            const finder = new CardPictureFinder(fetcher);
            const pending = finder.find(item, Date.now() + 600);
            setTimeout(() => cardFetches.release(), 400);
            await pending;
            held.pop();
            expect(seenTimeouts).toHaveLength(1);
            expect(seenTimeouts[0]).toBeLessThanOrEqual(220);
            // a place that is handed over after the time is spent: nothing is fetched, and the place goes straight back
            seenTimeouts.length = 0;
            const acquire = vi.spyOn(cardFetches, 'acquire').mockImplementation(async () => {
                await new Promise((resolve) => setTimeout(resolve, 150));
                return true;
            });
            const release = vi.spyOn(cardFetches, 'release').mockImplementation(() => undefined);
            try {
                expect(await finder.find(item, Date.now() + 100)).toEqual({ miss: 'page_timeout' });
                expect(seenTimeouts).toEqual([]);
                expect(release).toHaveBeenCalledTimes(1);
            } finally {
                acquire.mockRestore();
                release.mockRestore();
            }
        } finally {
            for (let place = 0; place < held.length; place++) cardFetches.release();
        }
    });

    it('hands a late answer over as a budget miss (an item in flight when the budget ended), not as a picture', async () => {
        vi.useFakeTimers();
        try {
            const finder = new CardPictureFinder(fakeFetcher({}).fetcher);
            // the answer comes after the budget, and before the timer that ends the run has run
            vi.spyOn(finder, 'find').mockImplementation(async () => {
                vi.setSystemTime(Date.now() + 500);
                return { miss: 'no_image' as const } as never;
            });
            const results: unknown[] = [];
            await finder.findEach([{ title: 'Lamp one', link: PAGE }], 200, (_index, result) => {
                results.push(result);
            });
            expect(results).toEqual([{ miss: 'budget' }]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a handler that throws at once loses only its own item: the others are still handed their answers', async () => {
        const finder = new CardPictureFinder(fakeFetcher({}).fetcher);
        vi.spyOn(finder, 'find').mockResolvedValue({ miss: 'no_image' as const } as never);
        const handed: number[] = [];
        await expect(
            finder.findEach(
                [
                    { title: 'Lamp one', link: PAGE },
                    { title: 'Lamp two', link: PAGE },
                    { title: 'Lamp three', link: PAGE },
                ],
                2_000,
                (index) => {
                    handed.push(index);
                    if (index === 0) throw new Error('boom');
                }
            )
        ).resolves.toBeUndefined();
        expect(handed.sort()).toEqual([0, 1, 2]);
    });
});
