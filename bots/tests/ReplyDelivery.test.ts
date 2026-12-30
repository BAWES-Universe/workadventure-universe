import { describe, expect, it } from 'vitest';
import { parseEmotionsFromResponse } from '../ai/EmotionParser';
import { ReplyDelivery } from '../voice/ReplyDelivery';
import { spokenVersion } from '../voice/SpokenText';

const face = '[EMOTION_UPDATE]{"context":"sincere","doneTalking":true}[/EMOTION_UPDATE]';

function answer(pieces: string[], question = 'What happened?') {
    const cue = new ReplyDelivery(question);
    const output = pieces.map(piece => cue.read(piece)).join('');
    const { cleanedResponse: text, emotions } = parseEmotionsFromResponse(output);
    return { text, spoken: spokenVersion(text, 200), expression: cue.forReply(text), emotions };
}

describe('one delivery cue for a spoken answer', () => {
    it('preserves the words and the face across every stream boundary', () => {
        for (const [marker, words, expression] of [
            ['␜', 'The picnic was cancelled.', 'restrained'],
            ['␝', 'مبروك، فزنا!', 'expressive'],
            ['␞', 'The boxes are in the hall.', undefined],
        ] as const) {
            const source = marker + words + face;
            for (let i = 0; i <= source.length; i++) {
                expect(answer([source.slice(0, i), source.slice(i)])).toMatchObject({
                    text: words, spoken: words, expression, emotions: { context: 'sincere', doneTalking: true },
                });
            }
        }
    });

    it('strips repeated, mixed, late and broken symbols even when each arrives separately', () => {
        for (const raw of ['Fine.', '␟Fine.', '␜␜Fine.', '␝␜Fine.', '␝␞Fine.', 'Fi␝ne.', 'Fine.␜', ' ␝Fine.', '\u001dFine.', '\ufffdFine.']) {
            expect(answer([...raw])).toMatchObject({ text: 'Fine.', spoken: 'Fine.', expression: undefined });
        }
        for (const raw of ['', '␜', '␝', '␞', '␟', '␜␝']) {
            expect(answer([...raw])).toMatchObject({ text: '', spoken: '', expression: undefined });
        }
    });

    it('uses only the last round of the answer and cannot carry a previous choice into an unmarked reply', () => {
        const cue = new ReplyDelivery('Share the results');
        cue.read('␜Checking.');
        cue.begin();
        cue.read('␝We won!');
        expect(cue.forReply('We won!')).toBe('expressive');
        cue.begin();
        cue.read('The list is here.');
        expect(cue.forReply('The list is here.')).toBeUndefined();
    });

    it('a cue cannot colour a decision on either side of the conversation', () => {
        for (const text of ['Yes.', 'No.', 'Should I pay?', 'Delete it', 'The route is unsafe.', 'Transfer funds', 'نَعَم.', 'لا.', 'احذف الملف', 'ادفع الآن', 'هذه حالة طوارئ', 'تحذير']) {
            expect(answer(['␝Good news!'], text).expression).toBeUndefined();
            expect(answer(['␜', text]).expression).toBeUndefined();
        }
    });
});
