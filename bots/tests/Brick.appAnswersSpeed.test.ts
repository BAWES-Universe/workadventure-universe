/** Cleaning stays fast on badly written pages: tags, comments, quotes and blocks that are opened and never closed. */
import { describe, expect, it } from 'vitest';
import { fitAppAnswer, fitAppAnswerCounted } from '../server/BrickAppAnswer';

const SIZE = 1_000_000;
const filled = (piece: string) => piece.repeat(Math.ceil(SIZE / piece.length));

describe('cleaning stays fast on badly written pages', () => {
    const pages: Array<[name: string, text: string]> = [
        ...['<', '<p ', '<br ', '<style>', '<!--', '<a href="', '<a "', '<head', '</'].map((piece): [string, string] => [`"${piece}" over and over`, `<html>${filled(piece)}`]),
        ...['<a ', '<script>', "<a href='"].map((piece): [string, string] => [`"${piece}" over and over, closed once at the end`, `<html>${filled(piece)}>`]),
        ['one link tag with very many attributes', `<html><a ${filled('x=1 ')}>w</a>`],
        ['one link tag with very many spaces', `<html><a ${filled(' ')}>w</a>`],
        ['one link tag with very many quoted values', `<html><a ${filled(`t="'" u='"'href=`)}>w</a>`],
        ['data with a quote that never closes', `[${filled('\\"')}`],
    ];

    it.each(pages)('%s', (name, text) => {
        const started = performance.now();
        fitAppAnswerCounted({ html: text }, 1_000, true, { chat: true });
        const took = performance.now() - started;
        console.log(`${name}: ${Math.round(took)} ms`);
        // Well under this on a laptop: the room is for a slow CI machine
        expect(took).toBeLessThan(2_000);
    });

    it('reads an ordinary page as before', () => {
        const page = `<html><HEAD><title>T</title></head><body><!-- note --><STYLE>p{}</style><header>Top</header><script>let a = "</p>";</SCRIPT><p>One <a href="https://example.com/a">link</a></p><br/><div>Two &amp; three</div>${'<p>more words here</p>'.repeat(20)}</body></html>`;
        const words = `Top One link\n\nTwo & three\n${Array(20).fill('more words here').join('\n')}`;
        expect(JSON.parse(fitAppAnswer({ page }, 600))).toEqual({ page: words });
        const chat = JSON.parse(fitAppAnswerCounted({ page }, 600, false, { chat: true }).text) as { page: string };
        expect(chat.page.replace(/\n\[Read from HTML:.*$/, '')).toBe(words.replace('One link', 'One link (https://example.com/a)'));
    });
});
