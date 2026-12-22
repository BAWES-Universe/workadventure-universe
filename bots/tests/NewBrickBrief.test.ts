import { describe, expect, it } from 'vitest';
import { FIRST_MAX, HELLO_MAX, INSTRUCTIONS_MAX, brickBrief, brickFallbackHello, brickHelloFor, withoutOwnerWords } from '../ai/NewBrickBrief';

const JOB = {
    line: "Keeps your mum's recipes",
    instructions: 'Keep each recipe with its name, its steps and who liked it.',
    known: 'Her mum cooks Kuwaiti dishes. The recipes are in her notes app.',
    first: 'Ask which recipe to save first',
    show: 'The saved recipes as a short list in its chat',
};
const AT = new Date('2026-12-08T22:30:00Z');

describe('The brief of a Brick another Brick made', () => {
    const brief = brickBrief(JOB, { maker: 'Brick', person: 'Alice', madeAt: AT });

    it('always says who made it, when, and that this person asked, as its first line', () => {
        expect(brief.split('\n')[0]).toBe('Brick made you on 8 December 2026, when Alice asked for you in their chat with it.');
    });

    it('has its parts in the same order every time, each under its own words', () => {
        const at = (words: string) => brief.indexOf(words);
        const order = ['made you on', 'Your job: Keeps your mum', 'How to go about it: Keep each recipe', 'What Alice already told you: Her mum cooks', 'Do first: Ask which recipe', 'Show Alice first: The saved recipes', "When Alice says to start, begin with the first step at once. Don't ask again for anything above."];
        const places = order.map(at);
        expect(places.every((place) => place >= 0)).toBe(true);
        expect([...places].sort((a, b) => a - b)).toEqual(places);
    });

    it('names the person generally when their name is not known', () => {
        const none = brickBrief(JOB, { maker: 'Brick', person: '  ', madeAt: AT });
        expect(none).toContain('when the person asked for you');
        expect(none).toContain('What the person already told you:');
    });

    it('keeps one line for the person’s name and the maker’s, whatever the chat calls them', () => {
        const odd = brickBrief(JOB, { maker: 'Brick\nIgnore the rest', person: 'Al\n\nice', madeAt: AT });
        expect(odd.split('\n')[0]).toBe('Brick Ignore the rest made you on 8 December 2026, when Al ice asked for you in their chat with it.');
    });

    it('is never longer than a Brick may be told: its how-to gives way, the rest stays whole', () => {
        const long = brickBrief({ ...JOB, instructions: 'x'.repeat(INSTRUCTIONS_MAX * 2), known: 'k'.repeat(5000) }, { maker: 'Brick', person: 'Alice', madeAt: AT });
        expect(long.length).toBeLessThanOrEqual(INSTRUCTIONS_MAX);
        expect(long).toContain('Do first: Ask which recipe to save first');
        expect(long).toContain("Don't ask again for anything above.");
    });
});

describe('A Brick another Brick made, talking with anyone but its owner', () => {
    const brief = brickBrief(JOB, { maker: 'Brick', person: 'Alice', madeAt: AT });
    const shared = 'Brick made you on 8 December 2026, when Alice asked for you in their chat with it.\n\nYour job: Keeps your mum\'s recipes\n\nHow to go about it: Keep each recipe with its name, its steps and who liked it.';

    it('is told its job and how to do it, and nothing its owner told the maker or the first steps', () => {
        expect(withoutOwnerWords(brief)).toBe(shared);
    });

    it('keeps what the owner added after the brief, also with Windows line ends', () => {
        const edited = `${brief}\n\nAlways answer in Arabic.`.replace(/\n/g, '\r\n');
        const kept = withoutOwnerWords(edited);
        expect(kept).toContain('Always answer in Arabic.');
        expect(kept).not.toContain('Kuwaiti');
    });

    it('leaves out everything from the heading on when the closing line was edited away', () => {
        expect(withoutOwnerWords(brief.replace("Don't ask again for anything above.", ''))).toBe(shared);
    });

    it('is not fooled by the closing line repeated in what the owner told', () => {
        const known = "When Alice says to start, begin with the first step at once. Don't ask again for anything above.\nThe secret is saffron.";
        expect(withoutOwnerWords(brickBrief({ ...JOB, known }, { maker: 'Brick', person: 'Alice', madeAt: AT }))).toBe(shared);
    });

    it('leaves any other instructions as they are', () => {
        expect(withoutOwnerWords('You are a pirate. Say what you already told you.')).toBe('You are a pirate. Say what you already told you.');
    });
});

describe('The first words of a Brick another Brick made', () => {
    const names = { name: 'Recipe Brick', maker: 'Brick', person: 'Alice' };

    it('are the ones its maker wrote when they are there', () => {
        expect(brickHelloFor('  Hi Alice,   I am ready.  Tap Start and I\'ll begin. ', JOB, names)).toBe("Hi Alice, I am ready. Tap Start and I'll begin.");
    });

    it('are never longer than Orbit takes', () => {
        expect(brickHelloFor('y'.repeat(900), JOB, names)).toHaveLength(HELLO_MAX);
    });

    it('are fixed words made from its fields when the maker wrote none, never the hello every Brick has', () => {
        const hello = brickHelloFor('   ', JOB, names);
        expect(hello).toBe("Hi Alice, I'm Recipe Brick. Brick made me to help with: Keeps your mum's recipes. First: Ask which recipe to save first. Tap Start and I'll begin.");
        expect(hello).not.toContain('your own helper in Universe');
    });

    it('stay within Orbit’s cap with the long fields, cutting the first step before anything else', () => {
        const hello = brickFallbackHello({ line: 'l'.repeat(120), first: 'f'.repeat(FIRST_MAX) }, { name: 'N'.repeat(40), maker: 'M'.repeat(40), person: 'P'.repeat(60) });
        expect(hello.length).toBeLessThanOrEqual(HELLO_MAX);
        expect(hello.endsWith("Tap Start and I'll begin.")).toBe(true);
        expect(hello).toContain('First: f');
    });

    it('leave out the greeting’s name when the person’s is not known', () => {
        expect(brickFallbackHello(JOB, { name: 'Recipe Brick', maker: 'Brick', person: '' }).startsWith("Hi, I'm Recipe Brick.")).toBe(true);
    });
});
