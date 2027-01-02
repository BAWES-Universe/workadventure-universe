import { describe, expect, it } from 'vitest';
import { speechSegments } from '../ai/SentenceSplitter';

describe('checked speech', () => {
    it.each([
        ['Dr. Zim chose 3.14 jars. What next?', ['Dr. Zim chose 3.14 jars.', 'What next?']],
        ['1. Open the box. 2. Add a jar.', ['1. Open the box.', '2. Add a jar.']],
        ['١. هل نختار ٣٫٥ أم ٤؟ نختار ٣٫٥.', ['١. هل نختار ٣٫٥ أم ٤؟', 'نختار ٣٫٥.']],
        ['د. زيم اختار ٢.٥ فقط. ثم رجع.', ['د. زيم اختار ٢.٥ فقط.', 'ثم رجع.']],
        ['«هل نبدأ؟» نعم، الآن.', ['«هل نبدأ؟»', 'نعم، الآن.']],
        ['هل نبدأ؟نعم!', ['هل نبدأ؟', 'نعم!']],
        ['“All done!” There is more. And more.', ['“All done!”', 'There is more. And more.']],
        ['All done', ['All done']],
        ['   ', []],
    ] as [string, string[]][])('finds the first whole sentence in %s', (text, expected) => {
        expect(speechSegments(text)).toEqual(expected);
    });

    it('bounds the first chunk with no punctuation without splitting a word or waiting', () => {
        const text = 'نختار شيئًا من هنا '.repeat(50).trim();
        const parts = speechSegments(text);
        expect(parts[0].length).toBeLessThanOrEqual(120);
        expect(parts.join(' ')).toBe(text);
        expect(speechSegments('x'.repeat(201))).toEqual(['x'.repeat(201)]);
    });
});
