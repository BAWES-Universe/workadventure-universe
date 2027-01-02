import { describe, expect, it } from 'vitest';
import { MAX_POINTED_ARTIFACTS, artifactIdOfCard, artifactIdsIn, pointedArtifactIds, repliedCardOf, repliedCardOfQuote, universeArtifactIdOf, withRepliedCard } from '../ai/ArtifactReferences';

const A = '0b7c1d2e-1111-4222-8333-944455556666';
const B = '1c8d2e3f-2222-4333-9444-a55566667777';
const C = '2d9e3f40-3333-4444-a555-b66677778888';

describe('the artifacts a person pointed at (game #1781)', () => {
    it('finds a pasted share link, in any case, with or without words around it', () => {
        expect(artifactIdsIn(`look at https://orbit.example/a/${A} please`)).toEqual([A]);
        expect(artifactIdsIn(`https://orbit.example/a/${A.toUpperCase()}`)).toEqual([A]);
        expect(artifactIdsIn(`(see https://orbit.dev.example/a/${A}/)`)).toEqual([A]);
    });

    it('finds a card line, and each id once, in the order written', () => {
        expect(artifactIdsIn(`::artifact:${B}:2:app::Board https://orbit.example/a/${A} https://orbit.example/a/${A}`)).toEqual([A, B]);
    });

    it('leaves out anything that is not an artifact id: other paths, short ids, ids glued to more characters', () => {
        expect(artifactIdsIn(`https://orbit.example/b/${A}`)).toEqual([]);
        expect(artifactIdsIn('https://orbit.example/a/art-1')).toEqual([]);
        expect(artifactIdsIn(`the id is ${A}`)).toEqual([]);
        expect(artifactIdsIn(`https://orbit.example/a/${A}9`)).toEqual([]);
        expect(artifactIdsIn(undefined)).toEqual([]);
        expect(artifactIdsIn('')).toEqual([]);
    });

    it('reads the id of a replied-to card, and nothing from a field that is not a card', () => {
        expect(artifactIdOfCard({ id: A, version: 2, title: 'Board', kind: 'app', maker: 'Scout' })).toBe(A);
        expect(artifactIdOfCard({ id: 'art-1' })).toBeUndefined();
        expect(artifactIdOfCard('x')).toBeUndefined();
        expect(artifactIdOfCard(null)).toBeUndefined();
        expect(artifactIdOfCard(undefined)).toBeUndefined();
    });

    it("counts only what the person wrote: a bot's lines never point at anything", () => {
        const history = [
            { sender: 'person' as const, message: `https://orbit.example/a/${A}` },
            { sender: 'bot' as const, message: `Here: https://orbit.example/a/${B} and ::artifact:${B}:1:app::Board` },
            { sender: 'person' as const, message: 'thanks' },
        ];
        expect(pointedArtifactIds(history)).toEqual([A]);
    });

    it('adds the card they replied to, then the links in their recent messages, newest first, each once', () => {
        const history = [
            { sender: 'person' as const, message: `old https://orbit.example/a/${A}` },
            { sender: 'person' as const, message: `new https://orbit.example/a/${B} and https://orbit.example/a/${A}` },
        ];
        expect(pointedArtifactIds(history, [C])).toEqual([C, B, A]);
        expect(pointedArtifactIds(undefined, [C])).toEqual([C]);
        expect(pointedArtifactIds(undefined)).toEqual([]);
    });

    it('takes no more than Orbit does', () => {
        const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        const history = [{ sender: 'person' as const, message: Array.from({ length: 30 }, (_, n) => `https://orbit.example/a/${id(n)}`).join(' ') }];
        expect(pointedArtifactIds(history)).toHaveLength(MAX_POINTED_ARTIFACTS);
    });
});

describe('a Universe share address read with the artifact reader (10 Dec)', () => {
    const orbit = 'https://orbit.example';

    it("finds the id of this Orbit's share address, in any case, with a slash, query or fragment", () => {
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}`, orbit)).toBe(A);
        expect(universeArtifactIdOf(`https://ORBIT.example/a/${A.toUpperCase()}/`, orbit)).toBe(A);
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}?from=chat#top`, orbit)).toBe(A);
        // As a person or the model may write it
        expect(universeArtifactIdOf(`orbit.example/a/${A}`, orbit)).toBe(A);
        // Orbit's address as the bot server is given it, with a path or a slash after it
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}`, 'https://orbit.example/')).toBe(A);
    });

    it("counts each of Orbit's addresses: the one the bot server calls and the one share links are built with, a local one too", () => {
        const both = ['http://admin:3000', 'https://orbit.example'];
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}`, both)).toBe(A);
        expect(universeArtifactIdOf(`http://admin:3000/a/${A}`, both)).toBe(A);
        expect(universeArtifactIdOf(`http://localhost:3000/a/${A}`, 'http://localhost:3000')).toBe(A);
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}`, ['', null, undefined, 'not a url'])).toBeUndefined();
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}`, [])).toBeUndefined();
    });

    it("leaves every other address a web page: another site, another port or scheme, other paths, no Orbit", () => {
        expect(universeArtifactIdOf(`https://other.example/a/${A}`, orbit)).toBeUndefined();
        expect(universeArtifactIdOf(`https://orbit.example.evil.test/a/${A}`, orbit)).toBeUndefined();
        expect(universeArtifactIdOf(`https://orbit.example:8443/a/${A}`, orbit)).toBeUndefined();
        expect(universeArtifactIdOf(`http://orbit.example/a/${A}`, orbit)).toBeUndefined();
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}/edit`, orbit)).toBeUndefined();
        expect(universeArtifactIdOf(`https://orbit.example/x/a/${A}`, orbit)).toBeUndefined();
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}x`, orbit)).toBeUndefined();
        expect(universeArtifactIdOf('https://orbit.example/a/not-an-id', orbit)).toBeUndefined();
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}`, '')).toBeUndefined();
        expect(universeArtifactIdOf(`https://orbit.example/a/${A}`, undefined)).toBeUndefined();
        expect(universeArtifactIdOf('', orbit)).toBeUndefined();
        expect(universeArtifactIdOf('file:///etc/passwd', orbit)).toBeUndefined();
    });

    it('reads an address written without its scheme but with a port as a host and port, not as a scheme', () => {
        const withPort = 'https://orbit.example:8443';
        expect(universeArtifactIdOf(`orbit.example:8443/a/${A}`, withPort)).toBe(A);
        expect(universeArtifactIdOf(`orbit.example:8443/a/${A}/?from=chat`, withPort)).toBe(A);
        expect(universeArtifactIdOf(`localhost:3000/a/${A}`, 'https://localhost:3000')).toBe(A);
        expect(universeArtifactIdOf(`orbit.example:8443/a/${A}`, orbit)).toBeUndefined();
        // A scheme the address names is still its own: a non-web one stays turned away.
        expect(universeArtifactIdOf(`ftp://orbit.example:8443/a/${A}`, withPort)).toBeUndefined();
        expect(universeArtifactIdOf(`javascript:alert(1)//orbit.example:8443/a/${A}`, withPort)).toBeUndefined();
    });

    it('finds the share address of an Orbit that lives under a path, and only under that path', () => {
        for (const base of ['https://orbit.example/orbit', 'https://orbit.example/orbit/']) {
            expect(universeArtifactIdOf(`https://orbit.example/orbit/a/${A}`, base)).toBe(A);
            expect(universeArtifactIdOf(`https://orbit.example/orbit/a/${A}/#top`, base)).toBe(A);
            expect(universeArtifactIdOf(`orbit.example/orbit/a/${A}`, base)).toBe(A);
            expect(universeArtifactIdOf(`https://orbit.example/a/${A}`, base)).toBeUndefined();
            expect(universeArtifactIdOf(`https://orbit.example/orbitx/a/${A}`, base)).toBeUndefined();
            expect(universeArtifactIdOf(`https://orbit.example/other/a/${A}`, base)).toBeUndefined();
            expect(universeArtifactIdOf(`https://orbit.example/orbit/a/${A}/edit`, base)).toBeUndefined();
        }
        // Either of Orbit's addresses may carry the path: the one share links are built with is matched with its own.
        expect(universeArtifactIdOf(`https://orbit.example/orbit/a/${A}`, ['http://admin:3000', 'https://orbit.example/orbit'])).toBe(A);
    });
});

describe('the card a person replied to ("Ask to change it")', () => {
    it('reads a quoted card line of nearby chat, with and without its kind', () => {
        expect(repliedCardOfQuote(`::artifact:${A}:2:app::Quests board`)).toEqual({ id: A, version: 2, title: 'Quests board' });
        expect(repliedCardOfQuote(`::artifact:${A}:1::Board`)).toEqual({ id: A, version: 1, title: 'Board' });
    });

    it('is nothing for a quote that is not a whole card', () => {
        expect(repliedCardOfQuote(`look ::artifact:${A}:2:app::Board`)).toBeUndefined();
        expect(repliedCardOfQuote(`::artifact:${A}:0:app::Board`)).toBeUndefined();
        expect(repliedCardOfQuote('make it bigger')).toBeUndefined();
        expect(repliedCardOfQuote(undefined)).toBeUndefined();
    });

    it('reads the card field of a direct message, on one line and without quotes in the title', () => {
        expect(repliedCardOf({ id: A, version: 3, title: 'My "best"\nboard', kind: 'app' })).toEqual({ id: A, version: 3, title: 'My best board' });
        expect(repliedCardOf({ id: A, title: 'No version' })).toBeUndefined();
        expect(repliedCardOf({ id: 'art-1', version: 1, title: 'Board' })).toBeUndefined();
    });

    it('names the card under their words, and the id stays pointed at when the line is read back', () => {
        const line = withRepliedCard('make the tiles bigger', { id: A, version: 2, title: 'Quests board' });
        expect(line).toBe(`make the tiles bigger\n(Replying to the card of the artifact "Quests board", version 2, artifact id ${A}.)`);
        expect(artifactIdsIn(line)).toEqual([A]);
    });

    it('points at the replied card only, whatever its title says', () => {
        const line = withRepliedCard('make the tiles bigger', { id: A, version: 2, title: `See https://orbit.example/a/${B} and ::artifact:${C}:1:app::x` });
        expect(artifactIdsIn(line)).toEqual([A]);
        // What the person wrote themselves still counts
        expect(artifactIdsIn(`https://orbit.example/a/${C}\n${line}`)).toEqual([C, A]);
    });
});
