/**
 * "An App can wake your Brick", asked for in chat (approved 25 Dec 2026): the card under the Brick's answer that says what
 * it will watch for and what it will then do, and starts when the person taps "Start watching". The bot server writes it
 * and edits it; the tap carries only the card's event and the person's own limit. Anything odd shows as plain words.
 */

/** The field of a bot's notice that carries the card. */
export const WAKE_OFFER_FIELD = "universe.wake_offer";
/** The event "Start watching" sends. */
export const WAKE_START_EVENT = "universe.wake_offer.start";

export type WakeOfferState =
    | "offered"
    | "watching"
    /** App use is used up: nothing would tell the Brick */
    | "no_room"
    /** The most goals and tasks at once */
    | "too_many"
    /** The times picked are closer together than allowed */
    | "too_often"
    /** The App can no longer be watched, or the Brick is off */
    | "unavailable"
    /** It could not be set up just now: the button stays */
    | "failed"
    /** No answer came in time, so it may or may not be watching */
    | "unsure"
    /** A newer card for the same thing in this chat took its place */
    | "replaced";

const STATES: readonly string[] = [
    "offered",
    "watching",
    "no_room",
    "too_many",
    "too_often",
    "unavailable",
    "failed",
    "unsure",
    "replaced",
];

/** The fewest minutes between two looks (0: as things come), and what each takes of the person's usage (approved 26 Dec 2026). */
export type WakePace = 0 | 60 | 120 | 1440;
export const WAKE_PACES: readonly WakePace[] = [0, 60, 120, 1440];
export const isWakePace = (value: unknown): value is WakePace => (WAKE_PACES as readonly unknown[]).includes(value);

export type WakeUse =
    | "more_than_tasks"
    | "very_little"
    | "a_little"
    | "quarter"
    | "half"
    | "most"
    | "each_time"
    | "own_key"
    | "no_limit"
    | "none";

const USES: readonly string[] = [
    "more_than_tasks",
    "very_little",
    "a_little",
    "quarter",
    "half",
    "most",
    "each_time",
    "own_key",
    "no_limit",
    "none",
];

/** What the Brick picked for a watch and what the card says of it. */
export interface WakePick {
    pace: WakePace;
    paces: { pace: WakePace; use: WakeUse }[];
    /** How many arrived last week (only what the search finds); null when that can't be counted, `more` when at least this. */
    lastWeek: number | null;
    more: boolean;
    /** The App's own search and the same in the person's words; absent when everything new wakes it. */
    search?: string;
    looksFor?: string;
}

export interface WakeOffer {
    v: 1;
    /** The Brick's grant of the App, and the App's event (null: the App is looked at on set times instead). */
    serverId: string;
    event: string | null;
    app: string;
    /** Orbit's own address of the App's picture. */
    logo: string | null;
    /** The job, in the person's words. */
    words: string;
    /** "Refund emails", and "Writes a reply": how the list of what wakes the Brick names it. */
    title: string;
    does: string;
    /** "A refund email lands in your Gmail" and "Scout reads it and writes a reply": the card's first two steps. */
    when: string;
    then: string;
    state: WakeOfferState;
    /** Absent on a card made before the Brick picked the pace: preview before starting. */
    pick?: WakePick;
}

type Rec = Record<string, unknown>;
const record = (value: unknown): Rec | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : undefined;

const text = (value: unknown, max: number): string | undefined =>
    typeof value === "string" && value.trim() !== "" && value.length <= max ? value : undefined;

/** One line, cut to `max` characters, without control or direction characters. */
export function wakeLine(value: unknown, max: number): string {
    if (typeof value !== "string") return "";
    const line = value
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return Array.from(line).slice(0, max).join("").trim();
}

export function parseWakePick(value: unknown): WakePick | undefined {
    const field = record(value);
    if (!field || !isWakePace(field.pace) || !Array.isArray(field.paces)) return undefined;
    const paces = field.paces.flatMap((one) => {
        const entry = record(one);
        return entry && isWakePace(entry.pace) && USES.includes(entry.use as string)
            ? [{ pace: entry.pace, use: entry.use as WakeUse }]
            : [];
    });
    if (!paces.some((one) => one.pace === field.pace)) return undefined;
    const lastWeek =
        typeof field.lastWeek === "number" && Number.isInteger(field.lastWeek) && field.lastWeek >= 0
            ? field.lastWeek
            : null;
    const search = text(field.search, 500);
    const looksFor = text(field.looksFor, 300);
    return {
        pace: field.pace,
        paces,
        lastWeek,
        more: field.more === true,
        ...(search && looksFor ? { search, looksFor } : {}),
    };
}

export function parseWakeOffer(value: unknown): WakeOffer | undefined {
    const field = record(value);
    if (!field || field.v !== 1 || !STATES.includes(field.state as string)) return undefined;
    const serverId = text(field.serverId, 64);
    const app = text(field.app, 255);
    const words = text(field.words, 2000);
    const title = text(field.title, 80);
    const does = text(field.does, 160);
    const when = text(field.when, 200);
    const then = text(field.then, 200);
    const event = field.event === null ? null : text(field.event, 255);
    if (!serverId || !app || !words || !title || !does || !when || !then || event === undefined) return undefined;
    const logo =
        typeof field.logo === "string" && /^\/api\/me\/apps\/logo\/[^\s?#]+$/.test(field.logo) ? field.logo : null;
    const pick = parseWakePick(field.pick);
    return {
        v: 1,
        serverId,
        event,
        app,
        logo,
        words,
        title,
        does,
        when,
        then,
        state: field.state as WakeOfferState,
        ...(pick ? { pick } : {}),
    };
}

/** What the person starts with: the pace on the card, or the maximum or time from an older client. */
export interface WakeStart {
    cardEventId: string;
    timeZone: string;
    maxPerDay?: number;
    /** "HH:MM": once a day. */
    time?: string;
    pace?: WakePace;
    /** An old offer needs the recommended pace before it can be accepted. Never sets up a watch. */
    preview?: true;
}

export interface WakeStartContent {
    v: 1;
    "m.relates_to": { rel_type: "m.reference"; event_id: string };
    time_zone: string;
    max_per_day?: number;
    time?: string;
    pace?: number;
    preview?: true;
}

export function wakeStartContent(start: WakeStart): WakeStartContent {
    return {
        v: 1,
        "m.relates_to": { rel_type: "m.reference", event_id: start.cardEventId },
        time_zone: start.timeZone,
        ...(start.maxPerDay !== undefined ? { max_per_day: start.maxPerDay } : {}),
        ...(start.time !== undefined ? { time: start.time } : {}),
        ...(start.preview ? { preview: true as const } : {}),
        ...(start.pace !== undefined ? { pace: start.pace } : {}),
    };
}

export function parseWakeStart(value: unknown): WakeStart | undefined {
    const content = record(value);
    if (!content || content.v !== 1) return undefined;
    const relation = record(content["m.relates_to"]);
    const cardEventId = relation?.rel_type === "m.reference" ? text(relation.event_id, 255) : undefined;
    const timeZone = text(content.time_zone, 64);
    if (!cardEventId || !timeZone) return undefined;
    if (content.preview !== undefined) {
        if (content.preview !== true || "max_per_day" in content || "time" in content || "pace" in content) {
            return undefined;
        }
        return { cardEventId, timeZone, preview: true };
    }
    const max = content.max_per_day;
    const maxPerDay =
        typeof max === "number" && Number.isInteger(max) && max >= 1 && max <= 2147483647 ? max : undefined;
    const time =
        typeof content.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(content.time) ? content.time : undefined;
    const pace = isWakePace(content.pace) ? content.pace : undefined;
    if (maxPerDay === undefined && time === undefined && pace === undefined) return undefined;
    return {
        cardEventId,
        timeZone,
        ...(maxPerDay !== undefined ? { maxPerDay } : {}),
        ...(time !== undefined ? { time } : {}),
        ...(pace !== undefined ? { pace } : {}),
    };
}
