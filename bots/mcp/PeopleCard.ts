/**
 * The send card of "Ask to meet" (Brick network, approved mock step 16): the person's Brick shows the exact words, and only a tap
 * on Send sends them, as a friend request with a reason.
 *
 * It is an ordinary approval card (`ToolApprovals`), built like the file cards (`ComputerFileCard.ts`): Orbit keeps the saved
 * action with the exact words that were shown, one tap wins, the card closes when nobody answers or the person writes something
 * else, and nothing is remembered (`deletesOrSends`: every message is asked about).
 *
 * Nothing here sends anything: the send is `AdminApiService.askToMeet`, run only by the tap (server/index.ts).
 */
import { detectLanguage } from '../matrix/BotStatusNotes';
import type { ToolServerEntry } from './MCPConnector';
import type { CardWords } from './ApprovalCard';
import type { GateDecision } from './ToolGate';

/** The saved action of the card. */
export const ASK_TO_MEET_TOOL = 'ask_to_meet';
/** The server it is saved under. It is ours and no App can be it. */
export const PEOPLE_SERVER = 'universe-people';
export const ASK_TO_MEET_FINGERPRINT = 'universe-people-ask-v1';
/** These cards have no setting of their own, so the revision never moves. */
export const PEOPLE_POLICY = 1;
/** The longest hello, in characters. Orbit enforces the same number (LinkedIn's invitation note limit). */
export const HELLO_MAX = 300;

/** Whether a saved action is this card: the name AND the server are ours. Never the name alone. */
export const isAskToMeetAction = (toolName: string, serverId: string | null | undefined): boolean => serverId === PEOPLE_SERVER && toolName === ASK_TO_MEET_TOOL;

/**
 * Invisible marks (controls, direction marks, breaks, word joiners and tag characters): they can make words read differently from
 * what was approved. A flag emoji spelled with tags stays, and so do the joiners Arabic and emoji need (U+200C, U+200D). The same
 * set Orbit removes.
 */
const FLAG_OR_UNSAFE = new RegExp(
    '(\\u{1f3f4}[\\u{e0030}-\\u{e0039}\\u{e0061}-\\u{e007a}]{2,6}\\u{e007f})|[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200b\\u200e\\u200f\\u2028-\\u202e\\u2060-\\u2064\\u2066-\\u206f\\ufeff\\u{e0000}-\\u{e007f}]',
    'gu'
);

/** One line without invisible marks. Spaces are folded again after the marks go, so cleaning twice gives the same words. */
const oneLine = (value: string): string =>
    value
        .replace(/\s+/g, ' ')
        .replace(FLAG_OR_UNSAFE, (_mark, flag: string | undefined) => flag ?? '')
        .replace(/\s+/g, ' ')
        .trim();

/** The hello as it is shown, saved and sent: one line, exactly as Orbit keeps it. Null when empty or too long (never cut). */
export function cleanHello(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const text = oneLine(value);
    return text && [...text].length <= HELLO_MAX ? text : null;
}

export interface AskToMeetArgs {
    targetUuid: string;
    /** Their name, as Orbit gave it (for the card's words). */
    name: string;
    hello: string;
}

/** The arguments of a saved action, or null when they are not exactly what this card is made of. */
export function askToMeetArgsOf(value: unknown): AskToMeetArgs | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (Object.keys(row).some((key) => key !== 'targetUuid' && key !== 'name' && key !== 'hello')) return null;
    const targetUuid = typeof row.targetUuid === 'string' && row.targetUuid ? row.targetUuid : null;
    const name = typeof row.name === 'string' ? oneLine(row.name).slice(0, 100) : '';
    const hello = cleanHello(row.hello);
    // Saved words that cleaning would change are not the words the card showed
    if (!targetUuid || !name || hello === null || hello !== row.hello) return null;
    return { targetUuid, name, hello };
}

/** Like other direct-chat notices, default to the language of the words being sent. */
export type PeopleLocale = 'en-US' | 'ar-SA';
export const peopleLocale = (text: unknown): PeopleLocale =>
    typeof text === 'string' && detectLanguage(text) === 'ar' ? 'ar-SA' : 'en-US';

/** The card's words (null for any other tool), with what the game needs for its Edit button and for "she said yes". */
export function peopleCardWords(toolName: string, args: Record<string, unknown>, locale: PeopleLocale = peopleLocale(args.hello)): CardWords | null {
    if (toolName !== ASK_TO_MEET_TOOL) return null;
    const shown = askToMeetArgsOf(args);
    const ar = locale === 'ar-SA';
    const buttons = ar ? { approve: 'إرسال', decline: 'عدم الإرسال' } : { approve: 'Send', decline: "Don't send" };
    if (!shown) return {
        title: ar ? 'إرسال طلب صداقة' : 'Send a friend request',
        lines: [{ text: ar ? 'تعذّرت قراءة الطلب، لذلك لن يُرسَل شيء.' : 'It could not be read, so nothing will be sent.' }],
        buttons,
        unfolded: true,
    };
    return {
        title: ar ? `هل أرسل هذه الرسالة إلى ${shown.name}؟` : `Send this to ${shown.name}?`,
        lines: [
            { text: shown.hello },
            { text: ar
                ? `لن يظهر لـ${shown.name} إلا نصّ هذه الرسالة وملفك الشخصي. عند موافقة ${shown.name}، تصبحان صديقين، ويمكن لكل منكما رؤية موقع الآخر ما لم يُعطّل مشاركة موقعه.`
                : `${shown.name} sees only these words and your profile. If ${shown.name} says yes you become friends, and friends see where each other are unless they turned that off.` },
        ],
        buttons,
        unfolded: true,
        meet: { uuid: shown.targetUuid, name: shown.name, hello: shown.hello },
    };
}

/** The gate's answer: always ask, under the heading that is never remembered. */
export function askToMeetVerdict(): Extract<GateDecision, { kind: 'ask' }> {
    return { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: PEOPLE_POLICY, fingerprint: ASK_TO_MEET_FINGERPRINT };
}

export function askToMeetEntry(botId: string): ToolServerEntry {
    return { botId, serverId: PEOPLE_SERVER, serverUrl: '', authType: 'none', title: 'Send a friend request', fingerprint: ASK_TO_MEET_FINGERPRINT };
}
