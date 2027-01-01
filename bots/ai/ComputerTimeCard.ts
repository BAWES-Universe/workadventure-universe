/**
 * This month's computer time is used up: the Brick offers to ask for more, or to wait until it renews and be reminded that morning,
 * and says whether the job starts again by itself. The offer rides on the Brick's own message; the tap comes back on the person's,
 * and both answers are fixed words (no model, nothing counted).
 */
import { isTimeZone, localToInstant } from './BrickTime';

/** On a Brick's message: the job the month's end stopped or holds (`ComputerTimeOut`). The game draws the card from it. */
export const COMPUTER_TIME_OUT_KEY = 'universe.computer_time_out';
/** On a person's message: what they tapped on that card (`ComputerTimeChoice`). */
export const COMPUTER_TIME_CHOICE_KEY = 'universe.computer_time_choice';

export interface ComputerTimeOut {
    title: string;
    /** When computer time renews (an instant). */
    renewsAt: string;
    /** The job waits and starts again by itself when there is computer time. */
    resumes: boolean;
}

export interface ComputerTimeChoice extends ComputerTimeOut {
    choice: 'ask' | 'wait';
    /** The clock on the screen it was tapped on. */
    timeZone: string | null;
}

export function computerTimeOutOf(value: unknown): ComputerTimeOut | null {
    if (!value || typeof value !== 'object') return null;
    const { title, renewsAt, resumes } = value as Record<string, unknown>;
    if (typeof title !== 'string' || !title.trim() || typeof renewsAt !== 'string' || !Number.isFinite(Date.parse(renewsAt))) return null;
    return { title: title.replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim().slice(0, 120), renewsAt: new Date(renewsAt).toISOString(), resumes: resumes === true };
}

export function computerTimeChoiceOf(value: unknown): ComputerTimeChoice | null {
    const out = computerTimeOutOf(value);
    if (!out) return null;
    const { choice, timeZone } = value as Record<string, unknown>;
    if (choice !== 'ask' && choice !== 'wait') return null;
    return { ...out, choice, timeZone: isTimeZone(timeZone) ? timeZone : null };
}

/** "1 Dec": the day the month renews (the month turns over at the start of the day in UTC). */
export function renewalDay(renewsAt: string, arabic = false): string {
    return dayOn(renewsAt, 'UTC', arabic);
}

/** "1 Dec": the day on a clock. */
function dayOn(instant: string, timeZone: string, arabic = false): string {
    return new Intl.DateTimeFormat(arabic ? 'ar-KW-u-ca-gregory' : 'en-GB', { day: 'numeric', month: 'short', timeZone }).format(new Date(instant));
}

/** The first 9:00 on their clock at or after the renewal: "that morning". */
export function reminderAt(renewsAt: string, timeZone: string): string {
    const renews = new Date(renewsAt).getTime();
    for (let days = 0; days < 3; days++) {
        const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(renews + days * 86_400_000));
        const at = localToInstant(`${day} 09:00`, timeZone);
        if (at && Date.parse(at) >= renews) return at;
    }
    return new Date(renews + 9 * 3_600_000).toISOString();
}

export const arabicJob = (title: string) =>
    (title.match(/\p{Script=Arabic}/gu)?.length ?? 0) > (title.match(/\p{Script=Latin}/gu)?.length ?? 0);

export function timeCardText(title: string): string {
    return arabicJob(title) ? `نفد وقت الحاسوب لمهمة «${title}».` : `Computer time is used up: “${title}”.`;
}

export function reminderWords(choice: ComputerTimeOut, arabic = arabicJob(choice.title)): string {
    if (arabic) return choice.resumes ? `تجدّد وقت الحاسوب، وستُستأنف «${choice.title}» تلقائيًا.` : `تجدّد وقت الحاسوب. اطلب مني متابعة «${choice.title}».`;
    return choice.resumes ? `Computer time is back, and “${choice.title}” starts again by itself.` : `Computer time is back. Ask me to carry on with “${choice.title}”.`;
}

/** A wait that arrives once that morning has gone: nothing is left to be reminded of. */
export function renewedSaid(choice: ComputerTimeOut, arabic = arabicJob(choice.title)): string {
    if (arabic) return choice.resumes ? `تجدّد وقت الحاسوب بالفعل. ستُستأنف «${choice.title}» تلقائيًا.` : `تجدّد وقت الحاسوب بالفعل. اطلب مني متابعة «${choice.title}».`;
    return `Your computer time has already renewed. ${choice.resumes ? `“${choice.title}” starts again by itself.` : `Ask me to carry on with “${choice.title}”.`}`;
}

export function waitSaid(choice: ComputerTimeChoice, arabic = arabicJob(choice.title)): string {
    const after = choice.resumes ? `“${choice.title}” starts again by itself, so there is nothing you need to do.` : `“${choice.title}” won't start again by itself: ask me to carry on then.`;
    // The day the reminder is set for, which west or east of the renewal can be another than the renewal's own
    const zone = choice.timeZone ?? 'UTC';
    if (arabic) {
        const day = dayOn(reminderAt(choice.renewsAt, zone), zone, true);
        const next = choice.resumes ? `ستُستأنف «${choice.title}» تلقائيًا، ولا يلزمك فعل شيء.` : `لن تُستأنف «${choice.title}» تلقائيًا، فاطلب مني متابعتها حينها.`;
        return `سأذكّرك صباح ${day}. ${next}`;
    }
    return `I'll remind you on the morning of ${dayOn(reminderAt(choice.renewsAt, zone), zone)}. ${after}`;
}

export function askedSaid(choice: ComputerTimeOut, arabic = arabicJob(choice.title)): string {
    if (arabic) {
        const next = choice.resumes ? `سأبدأ «${choice.title}» عند إضافته.` : `عند إضافته، اطلب مني متابعة «${choice.title}».`;
        return `طلبت من فريق Universe وقتًا إضافيًا للحاسوب. ${next}`;
    }
    return `I've asked the Universe team for more computer time. ${choice.resumes ? `I start “${choice.title}” when it's added.` : `When it's added, ask me to carry on with “${choice.title}”.`}`;
}

export const REMINDER_NOT_SET_TEXT = 'I couldn’t set that reminder just now. Tap it again in a moment, or ask me to remind you.';
export const REMINDER_NOT_SET_AR = 'تعذّر عليّ ضبط التذكير الآن. اضغط مجددًا بعد قليل، أو اطلب مني تذكيرك.';
