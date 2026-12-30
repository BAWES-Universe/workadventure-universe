/**
 * Tests for EmotionParser — emotion block handling during streaming.
 *
 * Covers:
 *  - parseEmotionsFromResponse on complete messages
 *  - hasEmotionBlock detection
 *  - The [EM detection pattern used by behaviors for streaming chunks
 *    (beforeEmotion extraction, empty fragments, mixed content)
 */
import { describe, it, expect } from 'vitest';
import { parseEmotionsFromResponse, hasEmotionBlock, moodOf, restoreMoodTag, withMoodTag } from '../ai/EmotionParser';

// --- parseEmotionsFromResponse (complete message, used on chunk.done) ---

describe('parseEmotionsFromResponse', () => {
    it('returns text unchanged when no emotion block present', () => {
        const result = parseEmotionsFromResponse('Hello world');
        expect(result.cleanedResponse).toBe('Hello world');
        expect(result.emotions).toBeNull();
    });

    it('strips complete emotion block and returns clean response', () => {
        const result = parseEmotionsFromResponse(
            'Paris, Khalid. You testing me?\n\n[EMOTION_UPDATE]\n{"personSentiment":0,"isInsult":false,"insultSeverity":0,"context":"sarcastic"}\n[/EMOTION_UPDATE]'
        );
        expect(result.cleanedResponse).toBe('Paris, Khalid. You testing me?');
        expect(result.emotions).not.toBeNull();
        expect(result.emotions?.personSentiment).toBe(0);
        expect(result.emotions?.isInsult).toBe(false);
        expect(result.emotions?.context).toBe('sarcastic');
    });

    it('preserves internal whitespace during trim (leading/trailing only)', () => {
        const result = parseEmotionsFromResponse('  Hello  world  ');
        expect(result.cleanedResponse).toBe('Hello  world');
    });
});

// --- hasEmotionBlock ---

describe('hasEmotionBlock', () => {
    it('detects complete emotion block', () => {
        expect(hasEmotionBlock('[EMOTION_UPDATE]\n{}\n[/EMOTION_UPDATE]')).toBe(true);
    });

    it('does not detect partial emotion tag', () => {
        expect(hasEmotionBlock('[EMOTION_UPD')).toBe(false);
        expect(hasEmotionBlock('[EM')).toBe(false);
    });

    it('returns false for normal text', () => {
        expect(hasEmotionBlock('Hello world')).toBe(false);
    });
});

// --- [EM detection pattern (used in behavior streaming loops) ---

describe('[EM fragment detection (behavior streaming pattern)', () => {
    /**
     * Replicates the pattern in IdleBehavior, PatrolBehavior, SocialBehavior
     * streaming loops (main + regeneration):
     *
     *   if (chunk.content.includes('[EM')) {
     *       const emotionIdx = chunk.content.indexOf('[EM');
     *       const beforeEmotion = chunk.content.substring(0, emotionIdx);
     *       if (beforeEmotion.trim()) {
     *           sendStreamMessage(beforeEmotion);
     *       }
     *       emotionBlockStarted = true;
     *   }
     */

    function extractBeforeEmotion(content: string): string | null {
        if (!content.includes('[EM')) return null;
        const emotionIdx = content.indexOf('[EM');
        const beforeEmotion = content.substring(0, emotionIdx);
        return beforeEmotion.trim() || null;
    }

    it('extracts text before [EMOTION_UPDATE] tag', () => {
        expect(extractBeforeEmotion('Paris, Khalid.[EMOTION_UPDATE]')).toBe('Paris, Khalid.');
    });

    it('extracts text before partial [EM fragment', () => {
        expect(extractBeforeEmotion('Some text[EM')).toBe('Some text');
    });

    it('does NOT match closing tag [/EMOTION_UPDATE] ([/EM lacks [EM substring)', () => {
        // '[/EMOTION_UPDATE]' does not contain '[EM' because
        // position 1 is '/' not '['. Closing is handled by
        // emotionBlockStarted already being true from the opening tag.
        expect(extractBeforeEmotion('[/EMOTION_UPDATE]')).toBeNull();
    });

    it('does NOT match partial closing tag [/EM', () => {
        expect(extractBeforeEmotion('[/EM')).toBeNull();
    });

    it('returns null when chunk starts with [EM (no preceding text)', () => {
        expect(extractBeforeEmotion('[EMOTION_UPDATE]')).toBeNull();
    });

    it('returns null for chunk with only [EM at start', () => {
        expect(extractBeforeEmotion('[EM')).toBeNull();
    });

    it('does not match [EM in normal text (no false positives)', () => {
        expect(extractBeforeEmotion('Hello world')).toBeNull();
    });

    it('extracts multiline text before emotion block', () => {
        const chunk = 'Line 1\nLine 2\n[EMOTION_UPDATE]\n{}\n[/EMOTION_UPDATE]';
        expect(extractBeforeEmotion(chunk)).toBe('Line 1\nLine 2');
    });

    it('handles text + emotion tag in single chunk (beforeEmotion capture)', () => {
        expect(extractBeforeEmotion('Some text[EMOTION_UPDATE]More text')).toBe('Some text');
        // 'More text' after the tag is lost — expected since the system
        // prompt puts the emotion block at the END of every response.
    });

    it('simulates pendingBracket boundary split across chunks', () => {
        // When [EMOTION_UPDATE] is split as "Hello[" + "EMOTION_UPDATE]":
        // Chunk 1: "Hello[" — no [EM detected, [ leaks without pendingBracket
        expect(extractBeforeEmotion('Hello[')).toBeNull();
        // Chunk 2: "EMOTION_UPDATE]" — [EM is at position 0, so null before it
        expect(extractBeforeEmotion('EMOTION_UPDATE]')).toBeNull();
        // Combined fullMessage check catches it across boundaries
        const fullMessage = 'Hello[EMOTION_UPDATE]';
        expect(fullMessage.includes('[EM')).toBe(true);
        // Chunk 2 starts with EM (no leading text) — beforeEmotion is empty
        const emotionIdx = 'EMOTION_UPDATE]'.indexOf('[EM');
        expect(emotionIdx).toBe(-1); // No [EM in the second chunk alone
        // This is why the fullMessage check is needed
    });
});


// --- moodOf: the emoji beside the bot's Woka (#1667) ---

describe('moodOf', () => {
    const feel = (personSentiment: number, context: string = 'neutral', isInsult = false, insultSeverity = 0) =>
        moodOf({ personSentiment, isInsult, insultSeverity, context });

    it('has no emoji when the reply carried no emotion block', () => {
        expect(moodOf(null)).toBeUndefined();
        expect(moodOf(undefined)).toBeUndefined();
    });

    it('smiles at kind people and a joke', () => {
        expect(feel(80)).toBe('😄');
        expect(feel(30)).toBe('🙂');
        expect(feel(0, 'joking')).toBe('😄');
        expect(feel(0)).toBe('🙂');
    });

    it('is put out by an insult, more so by a harsh one', () => {
        expect(feel(-60, 'angry', true, 3)).toBe('😒');
        expect(feel(-90, 'angry', true, 9)).toBe('😠');
    });

    it('is worried by an upset person and unconvinced by sarcasm', () => {
        expect(feel(-20, 'frustrated')).toBe('😟');
        expect(feel(-50)).toBe('😟');
        expect(feel(-15)).toBe('😕');
        expect(feel(0, 'sarcastic')).toBe('😏');
    });
});

describe('doneTalking (#1670)', () => {
    const parse = (extra: string) =>
        parseEmotionsFromResponse(`[EMOTION_UPDATE]{"personSentiment":0,"isInsult":false,"insultSeverity":0,"context":"neutral"${extra}}[/EMOTION_UPDATE]`);

    it('is read only when the bot wrote the boolean true', () => {
        expect(parse(', "doneTalking": true').emotions?.doneTalking).toBe(true);
        for (const extra of ['', ', "doneTalking": false', ', "doneTalking": "true"', ', "doneTalking": 1']) {
            expect(parse(extra).emotions?.doneTalking).toBeUndefined();
        }
    });

    it('leaves no words when the bot wrote only the block', () => {
        expect(parse(', "doneTalking": true').cleanedResponse).toBe('');
    });
});

describe('a mood note written without its opening tag', () => {
    const note = '{"personSentiment": 5, "isInsult": false, "insultSeverity": 0, "context": "neutral"}\n[/EMOTION_UPDATE]';
    const reply = `Nothing on the front page.\n${note}`;

    it('is read as the note and hidden from the reply', () => {
        const result = parseEmotionsFromResponse(reply);
        expect(result.cleanedResponse).toBe('Nothing on the front page.');
        expect(result.emotions).toMatchObject({ personSentiment: 5, context: 'neutral' });
    });

    it('leaves a reply with its tag, and other braces, as they are', () => {
        const whole = `Hi {name}.\n[EMOTION_UPDATE]\n${note}`;
        expect(restoreMoodTag(whole)).toBe(whole);
        expect(restoreMoodTag('Use {"a": 1} here')).toBe('Use {"a": 1} here');
    });

    /** What a streaming behavior has shown: everything before the opening tag. */
    const shown = async (pieces: string[]) => {
        async function* chunks() {
            for (const content of pieces) yield { content, done: false };
            yield { content: '', done: true };
        }
        let full = '';
        const onScreen: string[] = [];
        for await (const chunk of withMoodTag(chunks())) {
            full += chunk.content;
            onScreen.push(full.split('[EMOTION_UPDATE')[0]);
        }
        return { full, onScreen };
    };

    it('gets its tag back however the stream is split, with none of the note ever shown', async () => {
        for (let size = 1; size <= 9; size++) {
            const pieces = reply.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!;
            const { full, onScreen } = await shown(pieces);
            expect(onScreen.some((text) => text.includes('{') || text.includes('personSent'))).toBe(false);
            expect(parseEmotionsFromResponse(full).cleanedResponse).toBe('Nothing on the front page.');
        }
    });

    it('gives back a brace that turned out to be ordinary text', async () => {
        expect((await shown(['A set: {', '1, 2} and {', '"perso', 'n": 1}'])).full).toBe('A set: {1, 2} and {"person": 1}');
        expect((await shown(['ends with {'])).full).toBe('ends with {');
    });
});
