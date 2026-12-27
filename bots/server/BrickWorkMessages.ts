/**
 * The one line that says how a request to another Brick ended, when there is no answer to give (game #2277, the table in
 * docs/brick-work-dev.md). Fixed words built from Orbit's structured outcome alone: never a model's words, an App's result,
 * a file or an error. In Arabic when the request was written in Arabic.
 */
import { detectLanguage } from '../matrix/BotStatusNotes';
import type { WorkNotice } from './BrickWorkClient';

type Outcome = Pick<WorkNotice, 'status' | 'reason' | 'effects' | 'toName' | 'ask'>;

const WORDS = {
    en: {
        stopped: 'Stopped.',
        appRan: 'The approved App step already ran.',
        appUnsure: 'The App step started. I couldn’t confirm the result.',
        noAnswer: '{name} finished without an answer.',
        noAI: '{name} couldn’t reach its AI.',
        usage: '{name} couldn’t continue with the available usage.',
        access: 'Access changed before the work finished.',
        secondHop: '{name} tried to pass the work on again.',
        scope: 'That step was outside your request.',
        openPair: 'These Bricks already had a request open.',
        loop: 'The same request came back with different instructions.',
        declined: 'You declined the App step.',
        appFailed: 'The App step didn’t finish.',
    },
    ar: {
        stopped: 'تم الإيقاف.',
        appRan: 'خطوة التطبيق التي وافقت عليها نُفِّذت بالفعل.',
        appUnsure: 'بدأت خطوة التطبيق، ولم أتمكن من تأكيد النتيجة.',
        noAnswer: 'انتهى {name} دون إجابة.',
        noAI: 'تعذّر على {name} الوصول إلى الذكاء الاصطناعي الخاص به.',
        usage: 'لم يتمكن {name} من المتابعة ضمن الاستخدام المتاح.',
        access: 'تغيّرت صلاحية الوصول قبل اكتمال العمل.',
        secondHop: 'حاول {name} تمرير العمل مرة أخرى.',
        scope: 'هذه الخطوة خارج طلبك.',
        openPair: 'يوجد طلب مفتوح بالفعل بين هذين الـ Brick.',
        loop: 'عاد الطلب نفسه بتعليمات مختلفة.',
        declined: 'رفضتَ خطوة التطبيق.',
        appFailed: 'لم تكتمل خطوة التطبيق.',
    },
};

export function describeWorkEnd({ status, reason, effects, toName, ask }: Outcome): string {
    const words = WORDS[detectLanguage(ask) === 'ar' ? 'ar' : 'en'];
    const named = (line: string) => line.replace('{name}', () => toName);
    // An App step that may have run is always said, so nobody does it a second time thinking it was called off
    const effect = effects.includes('uncertain') ? words.appUnsure : effects.includes('done') ? words.appRan : '';
    if (status === 'stopped') return effect ? `${words.stopped} ${effect}` : words.stopped;
    const byReason: Record<string, string> = {
        provider_down: words.noAI,
        usage: words.usage,
        access: words.access,
        second_hop: words.secondHop,
        scope: words.scope,
        open_pair: words.openPair,
        loop: words.loop,
        declined: words.declined,
        failed: words.appFailed,
        uncertain: words.appUnsure,
    };
    const line = named(byReason[reason ?? ''] ?? words.noAnswer);
    return effect && effect !== line ? `${line} ${effect}` : line;
}

/** What the reply that made a request says when the model wrote no words with it: a reply with none would be taken for a failed one. */
export const workSentText = (request: string): string =>
    detectLanguage(request) === 'ar' ? 'تم إرسال الطلب. ستصل الإجابة إلى هذه المحادثة.' : 'Request sent. The answer will come to this chat.';
