import { describe, expect, it } from 'vitest';
import { describe as measuredWords, backedOnly, unsupported, type Measured } from '../../ai/hands/facts';

/** The bass is as strong at the start as in the loudest part: the case the trial got wrong. */
const song: Measured = {
    sha256: 'x',
    seconds: 168,
    sections: (
        [
            [0, 32, -14, -30],
            [32, 96, -13, -20],
            [96, 140, -26, -28],
            [140, 168, -13, -19],
        ] as const
    ).map(([from, to, low, middle]) => ({
        from,
        to,
        tempo: { bpm: 89.2, sure: false, note: 'could also be counted as 178.4' },
        level_db: { low, middle, high: -45 },
        hits: {},
    })),
    tempo_changes: [],
    key: { sure: false, note: 'could be D minor or Bb major' },
};
const held = (text: string) => unsupported(text, [song]).length > 0;

describe('words about loudness and bass', () => {
    it.each([
        'It has a quiet, bass-light opening.',
        'The first 32 seconds are a quiet bass-light opening.',
        '0:00-0:32 is bass-light.',
        'The quietest part is the ending.',
        'The loudest stretch is 1:36-2:20.',
        'At 1:40 it gets loud.',
        'The chorus is the loudest.',
        'المقدمة هادئة.',
    ])('holds back what the levels do not show: %s', (text) => {
        expect(held(text)).toBe(true);
    });

    it.each([
        '1:36-2:20 is quieter, with less to it: a quiet stretch.',
        'The quietest part is 1:36-2:20.',
        'At 2:20 it gets loud again.',
        'The first 32 seconds are not quiet.',
        'The intro is bass-heavy.',
        'There is a quiet part.',
        'I could make the opening quiet if you like.',
        'Should the intro be quieter?',
        'I am not sure the opening is quiet.',
        'It is a mellow, loud track.',
        'The room was quiet when I asked.',
        'The ending is louder than the intro.',
    ])('lets through what is so, or is no statement: %s', (text) => {
        expect(held(text)).toBe(false);
    });

    it('cuts only the sentence that is not so', () => {
        expect(backedOnly('The intro is quiet. The page is ready.', [song])).toBe('The page is ready.');
    });

    it('reads what a page shows and not its code', () => {
        const page = '<style>b{font-weight:heavy;box-shadow:0 0 4px soft}</style><script>const loud = intro;</script>';
        expect(unsupported(page, [song], { page: true, shown: 'Party night' })).toEqual([]);
        expect(unsupported(page, [song], { page: true, shown: 'Starts with a quiet intro' })).toHaveLength(1);
    });
});

describe('a tempo that could be counted two ways', () => {
    it('is told to the Brick as one plain figure', () => {
        expect(measuredWords(song)).toContain('about 89 BPM');
        expect(measuredWords(song)).not.toContain('178');
    });

    it('may be said as about that figure, and not as bare fact or as the other count', () => {
        expect(held('It runs at about 89 BPM.')).toBe(false);
        expect(held('Roughly 89 BPM all through.')).toBe(false);
        expect(held('It runs at 89 BPM.')).toBe(true);
        expect(held('It runs at about 178 BPM.')).toBe(true);
        expect(held('السرعة حوالي 89 BPM.')).toBe(false);
    });
});
