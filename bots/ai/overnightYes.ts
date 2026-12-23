/**
 * The yes that starts "go over our chats at night" (universe-ux #135). It spends on their key or share every night they talked, so
 * it is decided here, in code, never by the model: the Brick's first call puts a fixed question under its reply, and only the
 * person's next message after that reply reached them, read as a plain yes, lets a second call start it.
 */
import { tokensOf, NEGATING } from './ComputerControlTools';

export interface OvernightAsk {
    /** Counts the person's messages to this Brick. */
    turn: number;
    /** What they said this turn. */
    said: string;
    /** The turn whose reply carried "Shall I start?" to them: set only once that reply was delivered. */
    asked?: number;
    /** This message is the first one after the question reached them. */
    answering?: boolean;
    /** The turn a yes started nights in: the same call again in it says so without asking Orbit again. */
    startedTurn?: number;
}

/** Read through the same tokens as a message, so an Arabic word matches however its hamza is typed. */
const words = (...list: string[]) => new Set(list.flatMap(tokensOf));

const FIRST = words('yes', 'yeah', 'yea', 'yep', 'yup', 'sure', 'ok', 'okay', 'please', 'go', 'start', 'definitely', 'absolutely', 'of', 'نعم', 'ايه', 'ايوه', 'ايوة', 'ايوا', 'اي', 'تمام', 'اكيد', 'موافق', 'موافقة', 'طبعا', 'ماشي', 'اوكي', 'ابدا', 'ابدي', 'ابدئي', 'يلا');
/** Nothing else may stand beside the yes: a condition, another time or another thing makes it no plain yes. */
const FILLER = words(...FIRST, 'ahead', 'do', 'it', 'now', 'tonight', 'lets', 'for', 'i', 'thanks', 'thank', 'you', 'course', 'that', 'shall', 'the', 'and', 'لو', 'سمحت', 'شكرا', 'ذلك', 'فضلك', 'من');
const MAX_WORDS = 8;
/** A thumbs up on its own, in any skin tone. */
const THUMBS_UP = /^(?:\u{1F44D}[\u{1F3FB}-\u{1F3FF}]?\uFE0F?\s*)+$/u;

export function isPlainStartYes(message: string): boolean {
    if (THUMBS_UP.test(message.trim())) return true;
    const tokens = tokensOf(message);
    if (tokens.length === 0 || tokens.length > MAX_WORDS || tokens.some((word) => NEGATING.has(word))) return false;
    return FIRST.has(tokens[0]) && tokens.every((word) => FILLER.has(word));
}

/** A new message from the person. It answers the question only when that was delivered in the turn before. */
export function hearForOvernight(state: OvernightAsk, message: string): void {
    state.answering = state.asked !== undefined && state.asked === state.turn;
    state.asked = undefined;
    state.turn += 1;
    state.said = message;
}

/** Whether a call to start may start now. */
export function mayStartOvernight(state: OvernightAsk): boolean {
    return state.answering === true && isPlainStartYes(state.said);
}

/** The fixed words under the reply: what a night does, what pays for it, and the question. */
export function startQuestion(said: string): string {
    return /[\u0600-\u06FF]/.test(said)
        ? 'مراجعة محادثاتنا ليلاً: في كل يوم نتحدث فيه أقرأ محادثاتي معك فقط وأترك ملاحظات قصيرة في صفحتي. لن أراسلك إلا إذا احتجت إلى قرار منك. يُحتسب ذلك من مفتاح الذكاء الاصطناعي الخاص بك إن كان لديك، وإلا فمن الحصة المخصصة أصلاً للأهداف والمتابعات. يمكنك قول "توقف" في أي وقت. هل أبدأ؟'
        : 'Going over our chats at night: on each day we have talked, I reread only my own chats with you and leave short notes on my page. I will not message you unless I need a decision. It uses your own AI key if you have one, otherwise the share you already have for goals and checks. You can say "stop" at any time. Shall I start?';
}
