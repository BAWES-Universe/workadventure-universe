/**
 * Quiet hours in the open window. Orbit holds back the pushes; this is the same rule for the sound and the notification
 * an open Universe tab makes itself.
 */
import { get, writable } from "svelte/store";
import type { QuietHours } from "./Push/PushSettings";

/** The person's quiet hours as Orbit last gave them; null when off, for a guest, or before they are read. */
export const quietHoursStore = writable<QuietHours | null>(null);

/** What the message of a reminder set for a stated time carries: it rings in quiet hours too. */
export const ASKED_TIME_KEY = "net.bawes.universe.asked_time";

/** "HH:MM" and the weekday (0 is Sunday) now in `timeZone`. */
function localClock(now: Date, timeZone: string): { time: string; day: number } {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
    const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(part("weekday"));
    return { time: `${part("hour")}:${part("minute")}`, day };
}

/** Inside quiet hours, including ones that run past midnight: those belong to the day they start. Same as Orbit. */
export function inQuietHours(quietHours: QuietHours | null, now: Date): boolean {
    if (!quietHours) return false;
    const { start, end, days, timeZone } = quietHours;
    let clock: { time: string; day: number };
    try {
        clock = localClock(now, timeZone);
    } catch {
        // A time zone this browser does not know: nothing is held back here
        return false;
    }
    const { time, day } = clock;
    const chosen = (weekday: number) => !days || days.includes(weekday);
    if (start < end) return time >= start && time < end && chosen(day);
    return (time >= start && chosen(day)) || (time < end && chosen((day + 6) % 7));
}

export function isQuietNow(now = new Date()): boolean {
    return inQuietHours(get(quietHoursStore), now);
}

/** The mark is believed only from one of our own bots: `@bot_…` on this person's own chat server. */
export function isAskedTimeMessage(
    content: Record<string, unknown> | undefined,
    sender: string,
    ownUserId: string
): boolean {
    if (content?.[ASKED_TIME_KEY] !== true || !sender.startsWith("@bot_")) return false;
    return sender.slice(sender.indexOf(":")) === ownUserId.slice(ownUserId.indexOf(":"));
}
