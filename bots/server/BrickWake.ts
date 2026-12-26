/**
 * An App wakes a Brick (approved item 44), the bot server's part: what a run is told woke it, and the two fixed lines the Brick
 * says about it (the App was away; that was the day's most). Orbit hands all of it with the run. Nothing the App sent is here:
 * the Brick reads the App with its own tools, under the choices its owner already made.
 */

export interface RunWake {
    app: string;
    eventName: string | null;
    /** When what woke it arrived; null for a look at a set time, a Run now or a look after being away. */
    arrivedAt: string | null;
    away: { from: string; to: string } | null;
    /** This look follows the one before by a few minutes: what it reads came in since. */
    more?: boolean;
    /** This was the last wake of the owner's most a day: when it can be woken again. */
    restsUntil: string | null;
    maxPerDay: number | null;
    /** The App's search this watch is on: only what matches wakes it. */
    search?: string;
    /** This is the daily look at what that search left out: how many there are. */
    leftOut?: number;
    /** Orbit's own address of the App's picture, when it has one. */
    logo?: string | null;
}

/** The chat field of a message said by a woken run: the caption above it ("Shop Inbox · 9:05 AM"). */
export const WAKE_KEY = 'universe.wake';

export interface WakeCaption {
    v: 1;
    app: string;
    at: string;
    logo?: string;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const time = (value: unknown): string | null => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null);

export function wakeOf(raw: unknown): RunWake | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const wake = raw as Record<string, unknown>;
    const app = text(wake.app);
    if (!app) return null;
    const away = typeof wake.away === 'object' && wake.away !== null ? (wake.away as Record<string, unknown>) : null;
    const from = time(away?.from);
    const to = time(away?.to);
    return {
        app,
        eventName: text(wake.eventName),
        arrivedAt: time(wake.arrivedAt),
        away: from && to ? { from, to } : null,
        ...(wake.more === true ? { more: true } : {}),
        restsUntil: time(wake.restsUntil),
        maxPerDay: typeof wake.maxPerDay === 'number' ? wake.maxPerDay : null,
        ...(text(wake.search) ? { search: text(wake.search)!.slice(0, 500) } : {}),
        ...(typeof wake.leftOut === 'number' && wake.leftOut > 0 ? { leftOut: Math.floor(wake.leftOut) } : {}),
        ...(text(wake.logo) ? { logo: text(wake.logo) } : {}),
    };
}

export const captionOf = (wake: RunWake, now: Date = new Date()): WakeCaption => ({ v: 1, app: wake.app, at: wake.arrivedAt ?? now.toISOString(), ...(wake.logo ? { logo: wake.logo } : {}) });

const zoneOf = (timeZone: string): string => {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone });
        return timeZone;
    } catch {
        return 'UTC';
    }
};
/** A line about their own watch is in Arabic when they wrote its job in Arabic. */
const inArabic = (words: string): boolean => (words.match(/\p{Script=Arabic}/gu)?.length ?? 0) > (words.match(/\p{Script=Latin}/gu)?.length ?? 0);
const dayOnClock = (iso: string, timeZone: string, arabic: boolean): string =>
    new Intl.DateTimeFormat(arabic ? 'ar-u-nu-latn' : 'en-US', { timeZone: zoneOf(timeZone), weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));

/** A time on the owner's clock, with its day when that is not the day of `beside`. */
function onClock(iso: string, beside: string, timeZone: string, arabic: boolean): string {
    const day = (value: string) => dayOnClock(value, timeZone, arabic);
    const clock = new Intl.DateTimeFormat(arabic ? 'ar-u-nu-latn' : 'en-US', { timeZone: zoneOf(timeZone), hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
    if (day(iso) === day(beside)) return clock;
    return arabic ? `${clock} يوم ${day(iso)}` : `${clock} on ${day(iso)}`;
}

/** "It also says when it may have missed something": after the look that followed, with whether that look found anything. */
export function awayText(app: string, away: { from: string; to: string }, found: boolean, timeZone: string, words = '', complete = true): string {
    const arabic = inArabic(words);
    const from = onClock(away.from, away.to, timeZone, arabic);
    const to = onClock(away.to, away.to, timeZone, arabic);
    if (arabic) {
        const when = `تعذّر الوصول إلى ${app} من ${from} إلى ${to}.`;
        if (!complete) return `${when} تحققتُ مرة أخرى بعد ذلك، لكني لم أستطع الاطلاع على كل ما في تلك الفترة.`;
        return found ? `${when} تحققتُ مرة أخرى بعد ذلك، وما وجدته أعلاه.` : `${when} تحققتُ مرة أخرى بعد ذلك ولم أجد شيئًا فائتًا.`;
    }
    const when = `${app} was away from ${from} to ${to}.`;
    // A look that didn't read everything says so, whatever it did find: "nothing missed" and "what I found" both claim a full look
    if (!complete) return `${when} I checked again after, but couldn't look at everything from that time.`;
    return found ? `${when} I checked again after, and what I found is above.` : `${when} I checked again after and found nothing missed.`;
}

/** A chat link that opens the Brick's goals and tasks with this watch's "most a day" ready to change (game BrickChatLink). */
export const WAKE_MAX_LINK = '#wake-max=';

/** "That's 10 looks in a day, the most you set." with the button to raise it (approved 26 Dec 2026), in the language of the job's words. */
export function restText(max: number, restsUntil: string, timeZone: string, words: string, itemId: string, now: Date = new Date()): string {
    const zone = zoneOf(timeZone);
    const arabic = inArabic(words);
    const day = (value: Date) => new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).format(value);
    const clock = new Intl.DateTimeFormat(arabic ? 'ar-u-nu-latn' : 'en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(new Date(restsUntil));
    // A rest is never longer than a day, so another day is tomorrow
    const later = day(new Date(restsUntil)) !== day(now);
    const link = `${WAKE_MAX_LINK}${itemId}`;
    if (arabic) {
        const times = max === 1 ? 'مرة واحدة' : max === 2 ? 'مرتين' : max <= 10 ? `${max} مرات` : `${max} مرة`;
        return `اطّلعتُ ${times} في يوم واحد، وهو أقصى ما حدّدته. ما يصل الآن ينتظر حتى ${clock}${later ? ' غدًا' : ''}.\n\n[تغيير الحد](${link})`;
    }
    return `That's ${max} ${max === 1 ? 'look' : 'looks'} in a day, the most you set. What comes now waits until ${clock}${later ? ' tomorrow' : ''}.\n\n[Change the most](${link})`;
}

/** App use is used up: which Apps can't wake the Brick meanwhile, and the day it is back. Said once for all of them. */
export function appsWaitText(apps: string[], resumesAt: string, timeZone: string, words = ''): string {
    const arabic = inArabic(words);
    const day = dayOnClock(resumesAt, timeZone, arabic);
    if (arabic) return `لا يمكن لـ ${apps.join(' و')} تنبيهي الآن: استخدام التطبيقات لهذا الشهر قد نفد. سأعود إلى المراقبة من ${day}. يمكنك الدردشة معي كالمعتاد.`;
    const names = apps.length > 1 ? `${apps.slice(0, -1).join(', ')} and ${apps[apps.length - 1]}` : apps[0];
    return `${names} can't wake me for now: App use for this month is used up. I'll watch again from ${day}. You can still chat with me as usual.`;
}
