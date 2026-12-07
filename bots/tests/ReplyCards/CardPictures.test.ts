import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { CardPictureFinder, looksPrivate, readPageFacts, siteOf, titleIsAbout, wordsOf } from '../../services/CardPictures';
import { SafeFetchError, type SafeFetcher, type SafeFetchResult } from '../../services/SafeFetch';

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

    it('says a title is about an item when at least half its words are there', () => {
        expect(wordsOf('Lumo Fold Lamp!')).toEqual(['lumo', 'fold', 'lamp']);
        expect(titleIsAbout('Lumo Fold Lamp', ['Lumo Fold Lamp | Lumo Store'])).toBe(true);
        expect(titleIsAbout('Lumo Fold Lamp', ['Fold Lamp'])).toBe(true);
        expect(titleIsAbout('Lumo Fold Lamp', ['Cheap Phone Cases'])).toBe(false);
        expect(titleIsAbout('Lumo Fold Lamp', [])).toBe(false);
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
        ];
        for (const link of privateLinks) {
            const { fetcher, asked } = fakeFetcher({});
            expect(await new CardPictureFinder(fetcher).find({ title: 'Lamp', link }, soon())).toEqual({ miss: 'private_link' });
            expect(asked).toEqual([]);
        }
    });

    it('still opens an ordinary product link (words, numbers and a plain query)', () => {
        for (const link of [
            'https://lumo-store.example/products/fold-lamp',
            'https://lumo-store.example/p/fold-lamp-2024?color=white&size=m',
            'https://www.lumo-store.example/en/shop/desk-lamps/mush-mini-lamp.html',
            'https://atelier-home.example/mush?utm_source=brick',
        ]) {
            expect(looksPrivate(link)).toBe(false);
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
        const slow = {
            fetch: () => new Promise(() => undefined),
        } as unknown as SafeFetcher;
        const started = Date.now();
        const answers = await new CardPictureFinder(slow).findAll([{ title: 'Lamp one', link: PAGE }, { title: 'Lamp two', link: PAGE }], 300);
        expect(Date.now() - started).toBeLessThan(1500);
        expect(answers).toEqual([{ miss: 'budget' }, { miss: 'budget' }]);
    });

    it('answers an empty list at once', async () => {
        expect(await new CardPictureFinder(fakeFetcher({}).fetcher).findAll([])).toEqual([]);
    });
});
