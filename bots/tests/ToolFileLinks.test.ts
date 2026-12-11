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
        expect(fileLinksOf({ url: 'open https://x/a.png now' })).toEqual([]);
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
