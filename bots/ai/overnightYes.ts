/**
 * The yes that starts "go over our chats at night" (universe-ux #135). It spends on their key or share every night they talked, so
 * it is decided here, in code, never by the model: the Brick's first call puts a fixed question under its reply, and only the
 * person's next message, sent after that reply reached them and read as a plain yes, lets a second call start it. Messages wait
 * behind the reply being made, so the order they are read in is not enough: see `sentAtOf`.
 */
import { tokensOf, NEGATING } from './ComputerControlTools';

export interface OvernightAsk {
    /** Counts the person's messages to this Brick. */
    turn: number;
    /** What they said this turn. */
    said: string;
    /** When the reply carrying "Shall I start?" reached them (bot server clock), until their next message. */
    toldAt?: number;
    /** This message is their next one after the question, and was sent after it reached them. */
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

/**
 * The earlier of when a message was written (its Matrix time) and when it reached the bot server: after a question only when
 * both are, so neither a message that waited nor one Matrix hands over late passes for a later one. Unknown: never after.
 */
export function sentAtOf(message: { dmArrivedAt?: number; dmEventTs?: number } | undefined): number | undefined {
    const { dmArrivedAt, dmEventTs } = message ?? {};
    return dmArrivedAt === undefined || dmEventTs === undefined ? undefined : Math.min(dmArrivedAt, dmEventTs);
}

/** A new message from the person. It ends the question, and answers it only when it was sent after the question reached them. */
export function hearForOvernight(state: OvernightAsk, message: string, sentAt?: number): void {
    state.answering = state.toldAt !== undefined && sentAt !== undefined && sentAt > state.toldAt;
    state.toldAt = undefined;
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
