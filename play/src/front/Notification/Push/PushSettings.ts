/**
 * What someone wants notifications about, from whom and when, as Orbit keeps it for their account (#863). The
 * device's own on/off is not here: each browser says yes for itself.
 */
export type DmSource = "friends_members" | "friends" | "anyone";

export interface QuietHours {
    /** "HH:MM", 24 hours, in `timeZone` */
    start: string;
    end: string;
    timeZone: string;
    /** The weekdays a quiet stretch starts on (0 is Sunday); every day when left out. */
    days?: number[];
}

export interface PushSettings {
    directMessages: boolean;
    friendRequests: boolean;
    memberships: boolean;
    friendInRoom: boolean;
    friendLive: boolean;
    dmFrom: DmSource;
    /** Show message text; off shows "New message from Sara" */
    previews: boolean;
    /** null = Off */
    quietHours: QuietHours | null;
    /** The times and days kept while it is off. Only Orbit writes it. */
    savedQuietHours?: QuietHours;
}

export interface PushDeviceView {
    id: string;
    label: string;
    enabled: boolean;
    lastNotifiedAt: string | null;
    createdAt: string;
}

export interface PushOverview {
    /** null while notifications are not set up on this server */
    publicKey: string | null;
    settings: PushSettings;
    devices: PushDeviceView[];
}

/** The night offered the first time quiet hours are turned on. */
export const USUAL_NIGHT = { start: "22:00", end: "07:00" };

/** What turning quiet hours on saves: the times and days kept from before, else a usual night, read on this device's clock. */
export function quietHoursToTurnOn(saved: QuietHours | undefined, timeZone: string): QuietHours {
    return { ...USUAL_NIGHT, ...saved, timeZone };
}

/**
 * The days after a tap on one of them; left out when it is all seven. The last one stays: no day at all is what the
 * switch is for.
 */
export function toggleQuietDay(days: number[] | undefined, day: number): number[] | undefined {
    const current = days ?? [0, 1, 2, 3, 4, 5, 6];
    const next = current.includes(day) ? current.filter((other) => other !== day) : [...current, day].sort();
    if (next.length === 0) return current;
    return next.length === 7 ? undefined : next;
}

/** A weekday (0 is Sunday) in the player's language: "S" or "Sunday". */
export function weekdayName(day: number, locale: string, weekday: "narrow" | "long"): string {
    // 2026-01-04 is a Sunday
    return new Intl.DateTimeFormat(locale, { weekday, timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + day)));
}

/** "2 hours ago", "yesterday": when a device last got a notification. */
export function lastNotifiedLabel(lastNotifiedAt: string, now: number, locale: string): string {
    const seconds = Math.round((new Date(lastNotifiedAt).getTime() - now) / 1000);
    const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "long" });
    const abs = Math.abs(seconds);
    if (abs < 60) return format.format(0, "second");
    if (abs < 3600) return format.format(Math.round(seconds / 60), "minute");
    if (abs < 86400) return format.format(Math.round(seconds / 3600), "hour");
    return format.format(Math.round(seconds / 86400), "day");
}
