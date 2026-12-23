/**
 * A room's Brick visits another place (Orbit lib/room-brick-visit.ts, lib/room-brick-host.ts): what the Bricks page shows
 * about it, as Orbit tells it. Nothing in here talks to a server or reads a store, so every rule can be unit tested.
 */

/** Whom a visiting room Brick listens to: nobody, or the person it walks with. */
export type VisitOrders = "nobody" | "walker";

export interface VisitSettings {
    homeInstructions: boolean;
    orders: VisitOrders;
}

/** What the world the person is in has said: nothing asked, waiting, yes, no, or yes once and then sent home. */
export type VisitPermit = "asked" | "yes" | "no" | "home" | null;

export interface RoomBrickRow {
    id: string;
    name: string;
    look: string | null;
    home: { universe: string; room: string };
    atHome: boolean;
    settings: VisitSettings;
    permit: VisitPermit;
    /** `here`: it stands where the person is. False while it walks with them somewhere it may not stand. */
    visit: { mine: boolean; by: string; place: string | null; here: boolean } | null;
}

/** A room Brick from elsewhere, as the people who manage Bricks here see it. */
export interface HostedBrick {
    id: string;
    name: string;
    look: string | null;
    from: string;
    by: string;
    text: string;
    settings: VisitSettings;
    /** Which version of the words and settings this is: a yes is for that version only. */
    version: string;
}

export interface RoomVisits {
    place: { name: string; takesVisits: boolean } | null;
    bricks: RoomBrickRow[];
    hosting: { asks: HostedBrick[]; visitors: HostedBrick[]; allowed: HostedBrick[] } | null;
}

/** When a place may be asked again: the day and date too unless it is today, as the wait can be weeks. */
export function askAgainTime(retryAt: string, locale: string, now: Date = new Date()): string {
    const at = new Date(retryAt);
    const today = at.toDateString() === now.toDateString();
    try {
        return new Intl.DateTimeFormat(locale, {
            ...(today ? {} : { weekday: "short", day: "numeric", month: "short" }),
            hour: "numeric",
            minute: "2-digit",
        }).format(at);
    } catch {
        return at.toLocaleString();
    }
}

/** The longest text Orbit keeps for one place. */
export const VISIT_TEXT_MAX = 8000;

const NAME_MAX = 100;

const words = (value: unknown, max = NAME_MAX): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

const object = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function parseVisitSettings(value: unknown): VisitSettings {
    const stored = object(value);
    return {
        homeInstructions: stored?.homeInstructions === true,
        orders: stored?.orders === "walker" ? "walker" : "nobody",
    };
}

function parseRow(value: unknown): RoomBrickRow | undefined {
    const row = object(value);
    const id = words(row?.id, 200);
    if (!row || !id) return undefined;
    const home = object(row.home);
    const visit = object(row.visit);
    const permit = row.permit;
    return {
        id,
        name: words(row.name),
        look: typeof row.look === "string" ? row.look : null,
        home: { universe: words(home?.universe), room: words(home?.room) },
        atHome: row.atHome === true,
        settings: parseVisitSettings(row.settings),
        permit: permit === "asked" || permit === "yes" || permit === "no" || permit === "home" ? permit : null,
        visit: visit
            ? {
                  mine: visit.mine === true,
                  by: words(visit.by),
                  place: words(visit.place) || null,
                  here: visit.here === true,
              }
            : null,
    };
}

function parseHosted(value: unknown): HostedBrick | undefined {
    const row = object(value);
    const id = words(row?.id, 200);
    if (!row || !id) return undefined;
    return {
        id,
        name: words(row.name),
        look: typeof row.look === "string" ? row.look : null,
        from: words(row.from),
        by: words(row.by),
        text: words(row.text, VISIT_TEXT_MAX),
        settings: parseVisitSettings(row.settings),
        version: words(row.version),
    };
}

const defined = <T>(value: T | undefined): value is T => value !== undefined;

/** Orbit's answer to GET /api/room-bricks. Undefined when it is not one. */
export function parseRoomVisits(value: unknown): RoomVisits | undefined {
    const answer = object(value);
    if (!answer || !Array.isArray(answer.bricks)) return undefined;
    const place = object(answer.place);
    const hosting = object(answer.hosting);
    return {
        place: place ? { name: words(place.name), takesVisits: place.takesVisits === true } : null,
        bricks: list(answer.bricks).map(parseRow).filter(defined),
        hosting: hosting
            ? {
                  asks: list(hosting.asks).map(parseHosted).filter(defined),
                  visitors: list(hosting.visitors).map(parseHosted).filter(defined),
                  allowed: list(hosting.allowed).map(parseHosted).filter(defined),
              }
            : null,
    };
}

/**
 * The Bricks of the list, grouped by the universe they live in: those that can visit where the person is (never in their
 * own universe), and, at home, one that is out walking with them, so its visit can be ended from there.
 */
export function awayGroups(visits: RoomVisits | undefined): { universe: string; bricks: RoomBrickRow[] }[] {
    if (!visits?.place) return [];
    const groups = new Map<string, RoomBrickRow[]>();
    for (const brick of visits.bricks) {
        if (brick.atHome && !brick.visit?.mine) continue;
        groups.set(brick.home.universe, [...(groups.get(brick.home.universe) ?? []), brick]);
    }
    return [...groups].map(([universe, bricks]) => ({ universe, bricks }));
}

/**
 * What one row offers in this place: bring it, end its visit, ask again, or nothing (someone else has it, or the place
 * takes no visiting Bricks). `asked` waits for an answer and can be taken back. `away`: it walks with the person but may
 * not stand here, so it can be ended, and brought or asked for here.
 */
export type RowState = "bring" | "end" | "away" | "asked" | "no" | "home" | "out" | "closed";

export function rowState(brick: RoomBrickRow, place: RoomVisits["place"]): RowState {
    if (brick.visit && !brick.visit.mine) return "out";
    if (brick.visit?.here) return "end";
    if (brick.atHome || !place?.takesVisits) return brick.visit ? "away" : "closed";
    if (brick.permit === "asked") return "asked";
    if (brick.visit) return "away";
    if (brick.permit === "no" || brick.permit === "home") return brick.permit;
    return "bring";
}

/** The tag a visiting room Brick's player carries (`visiting-from:Mishmish Bakery`), beside `visiting:<name>`. */
export const VISITING_FROM_TAG_PREFIX = "visiting-from:";

export function visitingFrom(tags: readonly string[] | undefined): string | undefined {
    const tag = tags?.find((candidate) => candidate.startsWith(VISITING_FROM_TAG_PREFIX));
    const name = tag?.slice(VISITING_FROM_TAG_PREFIX.length).trim();
    return name ? name.slice(0, NAME_MAX) : undefined;
}
