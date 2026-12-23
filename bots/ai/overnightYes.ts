/**
 * The yes that starts "go over our chats at night" (universe-ux #135). It spends on their key or share every night they talked, so
 * it is decided here, in code, never by the model: the Brick's first call only records that it is about to ask, and only the
 * person's next message, read as a plain yes, lets the second call start it.
 */
import { tokensOf, NEGATING } from './ComputerControlTools';

export interface OvernightAsk {
    /** Counts the person's messages to this Brick. */
    turn: number;
    /** What they said this turn. */
    said: string;
    /** The turn in which the Brick was told to ask "Shall I start?". */
    asked?: number;
}

const FIRST = new Set(['yes', 'yeah', 'yea', 'yep', 'yup', 'sure', 'ok', 'okay', 'please', 'go', 'start', 'definitely', 'absolutely', 'of', 'نعم', 'ايه', 'ايوه', 'ايوا', 'اي', 'تمام', 'اكيد', 'موافق', 'طبعا', 'ماشي', 'اوكي', 'ابدا', 'ابدي', 'يلا']);
/** Nothing else may stand beside the yes: a condition, a time or another thing makes it no plain yes. */
const FILLER = new Set([...FIRST, 'ahead', 'do', 'it', 'now', 'thanks', 'thank', 'you', 'course', 'that', 'shall', 'the', 'and', 'لو', 'سمحت', 'شكرا', 'ذلك', 'فضلك', 'من']);
const MAX_WORDS = 8;

export function isPlainStartYes(message: string): boolean {
    const tokens = tokensOf(message);
    if (tokens.length === 0 || tokens.length > MAX_WORDS || tokens.some((word) => NEGATING.has(word))) return false;
    return FIRST.has(tokens[0]) && tokens.every((word) => FILLER.has(word));
}

/** A new message from the person. */
export function hearForOvernight(state: OvernightAsk, message: string): void {
    state.turn += 1;
    state.said = message;
}

/** Whether a call to start may start now. When not, it records that the question is being asked. */
export function mayStartOvernight(state: OvernightAsk): boolean {
    const yes = state.asked !== undefined && state.asked === state.turn - 1 && isPlainStartYes(state.said);
    state.asked = yes ? undefined : state.turn;
    return yes;
}
