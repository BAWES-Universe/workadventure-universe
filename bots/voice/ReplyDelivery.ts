import type { VoiceExpression } from './protocol';

/**
 * One BMP character, never a bracketed word the stream could split. Reserve the separator
 * pictures for this channel only. Neither a missing closing delimiter nor a truncated token
 * can eat the beginning of the answer. https://www.unicode.org/charts/PDF/U2400.pdf
 */
export const DELIVERY_NOTE =
    'For speech only, start the answer with exactly one of these symbols immediately before the first word. ' +
    'Use ␜ for bad news (gentle), ␝ for good news (brighter), ␞ otherwise. Decide only from the words. ' +
    'Always use ␞ for decisions, approvals, money, deletion, safety or doubt. Never judge or imitate the person. ' +
    'Leave the emotion block at the end as usual. Do not put the symbol in tools or their arguments.';

// Include the corresponding raw separators, a malformed adjacent separator, and a broken
// Unicode character. A malformed control never chooses a style.
const CONTROLS = /[\u001c-\u001f\u241c-\u241f\ufffd]/gu;

// For decisions use the voice already chosen even if the model chose otherwise. Check
// both sides independently, before shortening the answer. An unqualified yes/no counts.
function decision(words: string): boolean {
    const text = words.normalize('NFKD').replace(/[\p{M}\p{Cf}ـ]/gu, '').replace(/[_-]/g, ' ');
    return /\p{Sc}/u.test(text)
        || /\b(?:yes|no|yep|nope|sure|okay|ok|proceed|approv\w*|confirm\w*|authori[sz]\w*|consent)\b/iu.test(text)
        || /\b(?:pay\w*|paid|bill\w*|invoic\w*|purchas\w*|buy\w*|bought|charg\w*|spend\w*|money|refund\w*|transfer\w*|pric\w*|cost\w*|cash|bank\w*|card\w*|currency|dollars?|dinars?|usd|kwd|eur|gbp)\b/iu.test(text)
        || /\b(?:delet\w*|eras\w*|remov\w*|permanent\w*|irrevers\w*|wipe\w*)\b/iu.test(text)
        || /\b(?:danger\w*|risk\w*|safe\w*|unsafe|harm\w*|emergenc\w*|warning\w*|medic\w*|dose\w*|urgent)\b/iu.test(text)
        || /(?:^|[^\p{L}])(?:نعم|لا|اي|ايه|اجل|اكيد|موافق|تمام|اوكي|كلا)(?!\p{L})/u.test(text)
        || /تاكيد|توكد|تاكد|وافق|دفع|اشترا|شراء|تشتري|تحويل|مبلغ|تكلف|سعر|فاتور|بطاق|اموال|فلوس|نقود|دينار|دولار|ريال|حذف|مسح|ازال|نهائي|سلام[ةت]|خطر|طوارئ|طواري|امن|تحذير|دواء|جرع|طبي/u.test(text);
}

/** One turn's transient cue. It holds neither a transcript nor information about a person. */
export class ReplyDelivery {
    private readonly plain: boolean;
    private started = false;
    private seen = false;
    private selected?: VoiceExpression;

    constructor(question: string) {
        this.plain = decision(question);
    }

    /** Each new provider round replaces the previous round, including an acknowledgement before an App. */
    begin(): void {
        this.started = this.seen = false;
        this.selected = undefined;
    }

    /** Only the literal first character is eligible. Strip late, repeated and malformed controls too. */
    read(piece: string): string {
        const clean = piece.replace(CONTROLS, (mark: string, offset: number) => {
            this.selected = this.started || offset !== 0 || this.seen ? undefined
                : mark === '␜' ? 'restrained' : mark === '␝' ? 'expressive' : undefined;
            this.seen = true;
            return '';
        });
        if (clean) this.started = true;
        return clean;
    }

    /** Missing, invalid and serious replies omit the override and inherit the session's voice. */
    forReply(words: string): VoiceExpression | undefined {
        return !this.selected || !this.started || this.plain || /[?؟]/u.test(words) || decision(words) ? undefined : this.selected;
    }
}
