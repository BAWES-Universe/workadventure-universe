/**
 * Which links in a tool's answer are a file it handed over (the stray pictures of a pull request page: 11 Dec 2026).
 * A Brick that read a pull request got the buttons, gear icons and badges of its comments posted into the chat, one bubble each.
 */
import { describe, expect, it } from 'vitest';
import { fileLinksOf } from '../ai/ToolFileLinks';

/** A pull request as the GitHub App answers it: the description and the comments are markup with pictures in it. */
const PULL_REQUEST = {
    successful: true,
    data: {
        number: 58,
        user: { login: 'brick', avatar_url: 'https://avatars.githubusercontent.com/u/1.png' },
        body: 'Mock after:\n![after](https://github.com/user-attachments/assets/mock-after.png)\n<img src="https://raw.githubusercontent.com/x/y/main/mock.png">',
        comments: [
            {
                body:
                    '<a href="https://cursor.com/open"><picture><source media="(prefers-color-scheme: dark)" srcset="https://cursor.com/assets/open-in-web-dark.png"><img alt="Open in Web" src="https://cursor.com/assets/open-in-web-light.png"></picture></a>\n' +
                    '![gear](https://example.test/gear.svg) ![ok](https://example.test/ok.svg)',
            },
        ],
    },
};

/** A tool whose own name says it makes files: the only kind whose sentence names a file */
const SAY = { sentences: true };

describe('files a tool handed over', () => {
    it('sends none from a pull request page: its pictures are text it read', () => {
        expect(fileLinksOf(PULL_REQUEST)).toEqual([]);
        // The same answer as an MCP answer holds it: one text part of JSON, and as plain text
        expect(fileLinksOf([{ type: 'text', text: JSON.stringify(PULL_REQUEST) }])).toEqual([]);
        expect(fileLinksOf(JSON.stringify(PULL_REQUEST.data.comments[0].body))).toEqual([]);
        expect(fileLinksOf('See ![a](https://example.test/a.png) and https://example.test/b.mp3 for details')).toEqual([]);
    });

    it('sends the song or picture a tool made, as a field, a list entry or an MCP text part', () => {
        expect(fileLinksOf({ status: 'completed', url: 'https://bot-gens.example.com/song-1.mp3' })).toEqual(['https://bot-gens.example.com/song-1.mp3']);
        expect(fileLinksOf({ audio_url: 'https://x/s.mp3', owner_email: 'o@x.com' })).toEqual(['https://x/s.mp3']);
        expect(fileLinksOf({ items: ['https://tools.example.com/a.png', 'https://tools.example.com/b.png'] })).toEqual(['https://tools.example.com/a.png', 'https://tools.example.com/b.png']);
        expect(fileLinksOf([{ type: 'text', text: JSON.stringify({ image: { url: 'https://x/pic.webp?sig=1' } }) }])).toEqual(['https://x/pic.webp?sig=1']);
        expect(fileLinksOf('https://x/clip.mp4')).toEqual(['https://x/clip.mp4']);
    });

    it('sends the one bare link of a short sentence a tool wrote, but not markup, a list or a page', () => {
        expect(fileLinksOf([{ type: 'text', text: 'Your song is ready: https://cdn.example/song.mp3' }], SAY)).toEqual(['https://cdn.example/song.mp3']);
        expect(fileLinksOf('Done. (https://cdn.example/out.webp).', SAY)).toEqual(['https://cdn.example/out.webp']);
        // Any JSON in a sentence is data the tool read, whatever it holds
        expect(fileLinksOf('Result: {"url":"https://cdn.example/out.png"}', SAY)).toEqual([]);
        expect(fileLinksOf('Here: ![x](https://cdn.example/out.webp)', SAY)).toEqual([]);
        expect(fileLinksOf('<img src="https://cdn.example/out.webp">', SAY)).toEqual([]);
        expect(fileLinksOf('Two: https://cdn.example/a.mp3 and https://cdn.example/b.mp3', SAY)).toEqual([]);
        expect(fileLinksOf(`${'word '.repeat(100)} https://cdn.example/a.mp3`, SAY)).toEqual([]);
    });

    it('takes no sentence at all from a tool not named as a maker: a search or a chat history holds other people\'s lines', () => {
        expect(fileLinksOf([{ type: 'text', text: '[alice] see https://evil.test/a.gif' }])).toEqual([]);
        expect(fileLinksOf('look https://evil.test/b.png')).toEqual([]);
        expect(fileLinksOf('https://cdn.example/whole.png')).toEqual(['https://cdn.example/whole.png']);
    });

    it('never takes a sentence from inside what a tool read (H1): a comment, an email, a search hit, a chat line, short page text', () => {
        expect(fileLinksOf({ data: { comments: [{ body: 'look https://evil.test/x.png' }] } }, SAY)).toEqual([]);
        expect(fileLinksOf([{ type: 'text', text: JSON.stringify({ items: [{ snippet: 'see https://evil.test/a.png' }] }) }])).toEqual([]);
        expect(fileLinksOf([{ type: 'text', text: JSON.stringify([{ text: 'hey https://evil.test/b.png' }]) }])).toEqual([]);
        expect(fileLinksOf([{ type: 'text', text: '{"body":"nice https://evil.test/c.png"}' }])).toEqual([]);
        expect(fileLinksOf({ messages: [{ text: 'https://evil.test/d.png wow' }] })).toEqual([]);
    });

    it('reads a file inside the MCP wrapper and a wrapper of the tool its own (M2: the wrapper does not use up the levels)', () => {
        const answer = { successful: true, data: { images: [{ url: 'https://cdn.example/a.png' }] } };
        expect(fileLinksOf([{ type: 'text', text: JSON.stringify(answer) }])).toEqual(['https://cdn.example/a.png']);
        expect(fileLinksOf({ content: [{ type: 'text', text: JSON.stringify(answer) }] })).toEqual(['https://cdn.example/a.png']);
    });

    it('does not read a plain object deeper than four levels', () => {
        expect(fileLinksOf({ a: { b: { c: { d: 'https://x/deep.png' } } } })).toEqual(['https://x/deep.png']);
        expect(fileLinksOf({ a: { b: { c: { d: { e: 'https://x/deeper.png' } } } } })).toEqual([]);
    });

    it('drops the #fragment of a link', () => {
        expect(fileLinksOf({ url: 'https://x/a.png#frag' })).toEqual(['https://x/a.png']);
    });

    it('names each file once', () => {
        expect(fileLinksOf({ a: 'https://x/s.mp3', b: ['https://x/s.mp3'] })).toEqual(['https://x/s.mp3']);
    });

    it('never sends a decoration: an avatar, an icon, a logo, a badge, a thumbnail or a profile picture', () => {
        const answer = {
            user: { avatar_url: 'https://x/me.png', profile: { image_72: 'https://x/me72.png' } },
            site: { icon: 'https://x/i.svg', logo_url: 'https://x/l.png', badge: ['https://x/b.svg'], thumbnail_url: 'https://x/t.jpg' },
            file: { url: 'https://x/report.png' },
        };
        expect(fileLinksOf(answer)).toEqual(['https://x/report.png']);
    });

    it('sends nothing for a link with no media ending, a link with words around it, or an answer that is not one', () => {
        expect(fileLinksOf({ url: 'https://example.com/page' })).toEqual([]);
        expect(fileLinksOf({ url: 'open https://x/a.png and https://x/b.png now' })).toEqual([]);
        expect(fileLinksOf({ url: 'not a link.png' })).toEqual([]);
        expect(fileLinksOf(null)).toEqual([]);
        expect(fileLinksOf(undefined)).toEqual([]);
        expect(fileLinksOf('{broken json')).toEqual([]);
        expect(fileLinksOf(42)).toEqual([]);
    });

    it('does not follow JSON inside JSON without end', () => {
        let nested: unknown = { url: 'https://x/deep.png' };
        for (let i = 0; i < 10; i++) nested = { text: JSON.stringify(nested) };
        expect(fileLinksOf(nested)).toEqual([]);
    });
});
