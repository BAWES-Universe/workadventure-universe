import { PICTURE_SOURCES, REPLY_CARD_KINDS, ROW_ICONS, STEP_STATES, UNIVERSE_TARGETS } from "./kinds";
import { MAX_CAPTION_CHARS, MAX_ITEMS_PER_CARD, MAX_TITLE_CHARS, MIN_SHORTLIST_ITEMS } from "./limits";
import {
    CardRejected,
    own,
    readChoice,
    readHex,
    readInteger,
    readLink,
    readList,
    readRating,
    readRecord,
    readRef,
    readText,
} from "./text";
import type {
    ColoursCard,
    CompareCard,
    FactsCard,
    FeatureCard,
    ReplyCard,
    ReplyPicture,
    RowsCard,
    ShortlistCard,
    StepsCard,
    UniverseCard,
} from "./types";

type Rec = Record<string, unknown>;

/** Reads a field only if the sender gave it. */
function optional<T>(record: Rec, key: string, read: (value: unknown) => T): T | undefined {
    return Object.prototype.hasOwnProperty.call(record, key) ? read(record[key]) : undefined;
}

function title(value: unknown): string {
    return readText(value, MAX_TITLE_CHARS);
}

function short(value: unknown): string {
    return readText(value, MAX_CAPTION_CHARS);
}

function picture(value: unknown): ReplyPicture {
    // Whatever is wrong inside a picture makes it a bad picture, so the card's reason says where to look
    try {
        const record = readRecord(value, ["source", "media"]);
        return {
            source: readChoice(own(record, "source"), PICTURE_SOURCES),
            media: readRef(own(record, "media"), "bad_picture"),
        };
    } catch {
        throw new CardRejected("bad_picture");
    }
}

/** Drops keys whose value is undefined, so a card compares equal to what was sent. */
function clean<T extends object>(value: T): T {
    for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) delete value[key];
    return value;
}

function shortlist(record: Rec): ShortlistCard {
    const items = readList(own(record, "items"), MIN_SHORTLIST_ITEMS, MAX_ITEMS_PER_CARD).map((entry) => {
        const item = readRecord(entry, ["title"], ["source", "caption", "price", "rating", "link", "picture"]);
        return clean({
            title: title(own(item, "title")),
            source: optional(item, "source", short),
            caption: optional(item, "caption", short),
            price: optional(item, "price", short),
            rating: optional(item, "rating", readRating),
            link: optional(item, "link", readLink),
            picture: optional(item, "picture", picture),
        });
    });
    return clean({
        kind: "shortlist" as const,
        title: optional(record, "title", title),
        items,
        compare: optional(record, "compare", (value) => {
            if (typeof value !== "boolean") throw new CardRejected("bad_type");
            return value;
        }),
    });
}

function compare(record: Rec): CompareCard {
    const columns = readList(own(record, "columns"), 2, MAX_ITEMS_PER_CARD).map((entry) => {
        const column = readRecord(entry, ["title"], ["source", "link", "picture"]);
        return clean({
            title: title(own(column, "title")),
            source: optional(column, "source", short),
            link: optional(column, "link", readLink),
            picture: optional(column, "picture", picture),
        });
    });
    const rows = readList(own(record, "rows"), 1, MAX_ITEMS_PER_CARD).map((entry) => {
        const row = readRecord(entry, ["label", "values"]);
        const values = readList(own(row, "values"), columns.length, columns.length).map(short);
        return { label: short(own(row, "label")), values };
    });
    return clean({
        kind: "compare" as const,
        title: optional(record, "title", title),
        columns,
        rows,
        best: optional(record, "best", (value) => {
            const best = readRecord(value, ["column", "reason"]);
            return {
                column: readInteger(own(best, "column"), 0, columns.length - 1),
                reason: title(own(best, "reason")),
            };
        }),
    });
}

function steps(record: Rec): StepsCard {
    return clean({
        kind: "steps" as const,
        title: optional(record, "title", title),
        steps: readList(own(record, "steps"), 1, MAX_ITEMS_PER_CARD).map((entry) => {
            const step = readRecord(entry, ["label", "state"]);
            return { label: short(own(step, "label")), state: readChoice(own(step, "state"), STEP_STATES) };
        }),
    });
}

function facts(record: Rec): FactsCard {
    return clean({
        kind: "facts" as const,
        title: optional(record, "title", title),
        facts: readList(own(record, "facts"), 1, MAX_ITEMS_PER_CARD).map((entry) => {
            const fact = readRecord(entry, ["label", "value"]);
            return { label: short(own(fact, "label")), value: short(own(fact, "value")) };
        }),
        link: optional(record, "link", readLink),
    });
}

function colours(record: Rec): ColoursCard {
    return clean({
        kind: "colours" as const,
        title: optional(record, "title", title),
        colours: readList(own(record, "colours"), 1, MAX_ITEMS_PER_CARD).map((entry) => {
            const colour = readRecord(entry, ["name", "hex"]);
            return { name: short(own(colour, "name")), hex: readHex(own(colour, "hex")) };
        }),
    });
}

function feature(record: Rec): FeatureCard {
    return clean({
        kind: "feature" as const,
        title: title(own(record, "title")),
        caption: optional(record, "caption", short),
        source: optional(record, "source", short),
        link: optional(record, "link", readLink),
        picture: optional(record, "picture", picture),
    });
}

function rows(record: Rec): RowsCard {
    return clean({
        kind: "rows" as const,
        title: optional(record, "title", title),
        rows: readList(own(record, "rows"), 1, MAX_ITEMS_PER_CARD).map((entry) => {
            const row = readRecord(entry, ["icon", "label"], ["caption", "link"]);
            return clean({
                icon: readChoice(own(row, "icon"), ROW_ICONS),
                label: short(own(row, "label")),
                caption: optional(row, "caption", short),
                link: optional(row, "link", readLink),
            });
        }),
    });
}

function universe(record: Rec): UniverseCard {
    return clean({
        kind: "universe" as const,
        target: readChoice(own(record, "target"), UNIVERSE_TARGETS),
        id: readRef(own(record, "id"), "bad_text"),
        label: title(own(record, "label")),
        link: optional(record, "link", readLink),
    });
}

/** Fields each kind may have: anything else makes the whole card invalid. */
const KIND_FIELDS: Record<(typeof REPLY_CARD_KINDS)[number], { required: string[]; optional: string[] }> = {
    shortlist: { required: ["items"], optional: ["title", "compare"] },
    compare: { required: ["columns", "rows"], optional: ["title", "best"] },
    steps: { required: ["steps"], optional: ["title"] },
    facts: { required: ["facts"], optional: ["title", "link"] },
    colours: { required: ["colours"], optional: ["title"] },
    feature: { required: ["title"], optional: ["caption", "source", "link", "picture"] },
    rows: { required: ["rows"], optional: ["title"] },
    universe: { required: ["target", "id", "label"], optional: ["link"] },
};

/**
 * The card a sender described, or a `CardRejected` saying why not. Strict: an unknown kind, an unknown field, a wrong
 * type, a bad colour, a link that is not `https:`, or an over-long word makes the whole card invalid. Nothing is repaired.
 */
export function validateCard(value: unknown): ReplyCard {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new CardRejected("bad_type");
    const kind = own(value as Rec, "kind");
    if (typeof kind !== "string" || !(REPLY_CARD_KINDS as readonly string[]).includes(kind)) {
        throw new CardRejected("unknown_kind");
    }
    const fields = KIND_FIELDS[kind as (typeof REPLY_CARD_KINDS)[number]];
    const record = readRecord(value, ["kind", ...fields.required], fields.optional);
    switch (kind) {
        case "shortlist":
            return shortlist(record);
        case "compare":
            return compare(record);
        case "steps":
            return steps(record);
        case "facts":
            return facts(record);
        case "colours":
            return colours(record);
        case "feature":
            return feature(record);
        case "rows":
            return rows(record);
        default:
            return universe(record);
    }
}

/**
 * The entries of a card that can each have one picture, in order: a shortlist's items and a compare's columns. A pictures event points at one by
 * its place in this list. Undefined for a card whose entries take no picture from such an event.
 */
export function pictureSlots(card: ReplyCard): { title: string; link?: string; picture?: ReplyPicture }[] | undefined {
    if (card.kind === "shortlist") return card.items;
    if (card.kind === "compare") return card.columns;
    return undefined;
}

/** The pictures a card carries, in order. */
export function picturesOf(card: ReplyCard): ReplyPicture[] {
    switch (card.kind) {
        case "shortlist":
            return card.items.flatMap((item) => (item.picture ? [item.picture] : []));
        case "compare":
            return card.columns.flatMap((column) => (column.picture ? [column.picture] : []));
        case "feature":
            return card.picture ? [card.picture] : [];
        default:
            return [];
    }
}

/**
 * The card with only the first `allowed` pictures kept. A picture cap only removes pictures: the words are the same,
 * so the card's plain version does not change.
 */
export function keepPictures(card: ReplyCard, allowed: number): ReplyCard {
    let left = allowed;
    const keep = <T extends { picture?: ReplyPicture }>(entry: T): T => {
        if (!entry.picture) return entry;
        if (left > 0) {
            left--;
            return entry;
        }
        const rest = { ...entry };
        delete rest.picture;
        return rest;
    };
    switch (card.kind) {
        case "shortlist":
            return { ...card, items: card.items.map(keep) };
        case "compare":
            return { ...card, columns: card.columns.map(keep) };
        case "feature":
            return keep(card);
        default:
            return card;
    }
}
