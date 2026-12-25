/**
 * Bringing a Brick along (game #2005): what a Brick's page says about visiting, as Orbit tells it. Nothing in here talks
 * to a server or reads a store, so every rule can be unit tested.
 */

/**
 * What the page shows for the room the person is in: nothing to say yet (offer "Bring along"), this Brick walks beside
 * them (say where, offer "End visit"), or the place does not take visiting Bricks (one line; direct messages still work).
 */
export type BrickVisit =
    | { state: "none"; place: string | null }
    | { state: "visiting"; place: string }
    | { state: "blocked"; place: string }
    /** A host there asked this Brick to leave: it can come back with its person at `retryAt`. */
    | { state: "wait"; place: string; retryAt: string };

const PLACE_MAX = 100;

const placeOf = (value: unknown): string | null =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, PLACE_MAX) : null;

/** Orbit's answer to "what about visiting?" (GET, POST and DELETE of a Brick's visit). Undefined when it is not one. */
export function parseBrickVisit(value: unknown): BrickVisit | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { state, place, retryAt } = value as { state?: unknown; place?: unknown; retryAt?: unknown };
    const name = placeOf(place);
    if (state === "visiting") return { state, place: name ?? "" };
    // A place that does not take visits is always named: its line is "{place} doesn't take visiting Bricks"
    if (state === "blocked") return name ? { state, place: name } : undefined;
    if (state === "wait") return name && isTime(retryAt) ? { state, place: name, retryAt } : undefined;
    if (state === "none") return { state, place: name };
    return undefined;
}

const isTime = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

/** The words a wait is said with: the person's language. */
export interface WaitWords {
    bringAlongWait: (parameters: { name: string; place: string; when: string }) => string;
    waitToday: (parameters: { time: string }) => string;
    waitTomorrow: (parameters: { time: string }) => string;
    waitOn: (parameters: { day: string; time: string }) => string;
}

/** "A host asked Moss to leave {place}. It can come back tomorrow at 3:40 PM.", on this device's clock. */
export function waitLine(
    words: WaitWords,
    locale: string,
    wait: { name: string; place: string; retryAt: string },
    now: Date = new Date()
): string {
    const at = new Date(wait.retryAt);
    const time = at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
    const dayOf = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
    const days = dayOf(at) - dayOf(now);
    const when =
        days <= 0
            ? words.waitToday({ time })
            : days === 1
            ? words.waitTomorrow({ time })
            : words.waitOn({ day: at.toLocaleDateString(locale, { day: "numeric", month: "long" }), time });
    return words.bringAlongWait({ name: wait.name, place: wait.place, when });
}

/** What Orbit refuses a "Bring along" with: the place does not take visits, or the Brick is switched off. */
export type BringAlongRefusal = "not_taken" | "off" | "failed";

/** A Brick that lives in a room walks nowhere: Orbit names the room it lives in, and it has to be taken out first (#2005). */
export type LivesInRefusal = { livesIn: string };

/** A host asked it to leave this place not long ago: it can come back at `retryAt`. */
export type WaitRefusal = { place: string; retryAt: string };

/** What a "Bring along" can end in besides working: the visit began, but the Brick is not on this map (yet). */
export type BringAlongOutcome = BringAlongRefusal | "not_yet" | LivesInRefusal | WaitRefusal;

/** Whether the "Bring along" button is there: a Brick that is off cannot walk anywhere, and no room means no "here". */
export function canOfferBringAlong(brick: { enabled: boolean }, visit: BrickVisit | undefined): boolean {
    return brick.enabled && visit?.state === "none";
}

/** The tag a visiting Brick's player carries (`visiting:Khalid`), which the map reads to say who it walks with. */
export const VISITING_TAG_PREFIX = "visiting:";

/** The person a Brick walks with, read from a player's tags; undefined for anyone who is not a visiting Brick. */
export function visitingWith(tags: readonly string[] | undefined): string | undefined {
    const tag = tags?.find((candidate) => candidate.startsWith(VISITING_TAG_PREFIX));
    const name = tag?.slice(VISITING_TAG_PREFIX.length).trim();
    return name ? name.slice(0, PLACE_MAX) : undefined;
}
