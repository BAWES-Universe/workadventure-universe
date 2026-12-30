import { loudnessFault } from '../../ai/hands/loudness';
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

describe('each thing said is held against the stretch beside it', () => {
    /** Quiet and thin until 0:40, loud to 2:30, then softer to the end at 3:20. */
    const other: Measured = {
        ...song,
        seconds: 200,
        sections: (
            [
                [0, 40, -38, -25],
                [40, 150, -11, -13],
                [150, 200, -24, -21],
            ] as const
        ).map(([from, to, low, middle]) => ({ ...song.sections[0], from, to, level_db: { low, middle, high: -45 } })),
    };
    const wrong = (text: string) => unsupported(text, [other]).filter((why) => why.startsWith('It says "')).length > 0;

    it.each([
        'Soft for the first 40 seconds, then it turns loud.',
        'You get a hushed intro and a loud stretch from 0:40 to 2:30.',
        'From 0:40 it is loud, but the outro is quieter.',
        'The beginning is quiet, while the middle is loud.',
        'It is never quiet between 0:40 and 2:30.',
        'Nowhere in the intro is it loud.',
        'The ending is far from the loudest.',
        'A warm, soft orange light comes up at 1:00.',
        'At 0:40 the glow turns from soft to bright as it gets loud.',
        'The outro is quieter than the middle.',
        'In the intro, the bass is light and it feels hushed.',
        'المقدمة هادئة ثم يصبح صاخبا عند 0:40.',
        'Is the intro loud?',
    ])('lets through what is so: %s', (text) => {
        expect(wrong(text)).toBe(false);
    });

    it.each([
        'It kicks off loud and bass-heavy.',
        'Quiet until 0:40, then quiet again until 2:30.',
        'If you press play, the intro is loud.',
        'The opening is thunderous, can you hear it?',
        'It gets quiet in the middle.',
        'النهاية صاخبة.',
        'The intro has a heavy low end.',
    ])('holds back what is not: %s', (text) => {
        expect(wrong(text)).toBe(true);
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

describe('two opposite words with fewer places than words say nothing', () => {
    // A quiet, bass-light first half minute; a loud middle to 2:00; a quiet end
    const t = { bpm: 120, sure: true };
    const part = (from: number, to: number, low: number, middle: number, high: number) => ({ from, to, tempo: t, level_db: { low, middle, high } });
    const other = { seconds: 180, sections: [part(0, 31, -40, -24, -30), part(31, 120, -12, -12, -16), part(120, 180, -22, -20, -26)] };

    it.each([
        'The first half minute is bass-light, the rest is not.',
        'After a soft start the song gets loud at 0:31 and calms down at 2:00.',
        'Loud from 0:31 to 2:00, quiet before and after.',
        'It drops from loud to quiet at 2:00.',
        'It is loud between a quiet intro and a quiet outro.',
        'Quiet at first, loud from 0:31.',
        '0:00-0:31: quiet, bass-light. 0:31-2:00: loud, bass-heavy.',
        'من 0:31 إلى 2:00 الصوت صاخب، وقبلها هادئ.',
    ])('lets a true sentence be: %s', (text) => {
        expect(loudnessFault(text, other)).toBeNull();
    });

    it.each(['It ends loud.', 'The opening is loud.', 'من 0:00 إلى 0:31 الصوت صاخب.'])('still holds back what is not so: %s', (text) => {
        expect(loudnessFault(text, other)).not.toBeNull();
    });
});
