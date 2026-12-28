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
    return { v: 1, serverId, event, app, logo, words, title, does, when, then, state: field.state as WakeOfferState };
}

/** What the person picks as they start: the most times a day, or when to look, on their own clock. */
export interface WakeStart {
    cardEventId: string;
    timeZone: string;
    maxPerDay?: number;
    /** "HH:MM": once a day. */
    time?: string;
}

export interface WakeStartContent {
    v: 1;
    "m.relates_to": { rel_type: "m.reference"; event_id: string };
    time_zone: string;
    max_per_day?: number;
    time?: string;
}

export function wakeStartContent(start: WakeStart): WakeStartContent {
    return {
        v: 1,
        "m.relates_to": { rel_type: "m.reference", event_id: start.cardEventId },
        time_zone: start.timeZone,
        ...(start.maxPerDay !== undefined ? { max_per_day: start.maxPerDay } : {}),
        ...(start.time !== undefined ? { time: start.time } : {}),
    };
}

export function parseWakeStart(value: unknown): WakeStart | undefined {
    const content = record(value);
    if (!content || content.v !== 1) return undefined;
    const relation = record(content["m.relates_to"]);
    const cardEventId = relation?.rel_type === "m.reference" ? text(relation.event_id, 255) : undefined;
    const timeZone = text(content.time_zone, 64);
    if (!cardEventId || !timeZone) return undefined;
    const max = content.max_per_day;
    const maxPerDay =
        typeof max === "number" && Number.isInteger(max) && max >= 1 && max <= 2147483647 ? max : undefined;
    const time =
        typeof content.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(content.time) ? content.time : undefined;
    if (maxPerDay === undefined && time === undefined) return undefined;
    return {
        cardEventId,
        timeZone,
        ...(maxPerDay !== undefined ? { maxPerDay } : {}),
        ...(time !== undefined ? { time } : {}),
    };
}
