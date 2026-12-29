import type { ReplyCardKind } from "./kinds";

/** The field of a bot's direct-message reply that carries its cards, next to `universe.room_link`. */
export const REPLY_BLOCKS_FIELD = "universe.blocks";
/** The only version of the field there is. Anything else is shown as plain words. */
export const REPLY_BLOCKS_VERSION = 1;

/**
 * Where a card's picture came from. A picture is shown only when it belongs to the exact thing in its row:
 * `page` is the linked page's own photo, `chat` a picture someone sent in the chat, `made` a picture the Brick made
 * because it was asked (labelled "Made by Brick", never a product photo), `universe` Universe's own (avatars, rooms, Apps).
 */
export type ReplyPictureSource = "page" | "chat" | "made" | "universe";

/**
 * A picture is named by an authorized media reference, never by a web address. The game resolves it through its own
 * authorized route, and shows a tile when it cannot.
 */
export interface ReplyPicture {
    source: ReplyPictureSource;
    media: string;
}

export interface ShortlistItem {
    title: string;
    /** The shop or site name. */
    source?: string;
    caption?: string;
    /** As the Brick wrote it, with its currency ("KWD 14.500"). */
    price?: string;
    /** 0 to 5. Only a rating the page really shows. */
    rating?: number;
    /** An `https:` page. The item's title and shop name are one real link to it, next to the real domain. */
    link?: string;
    picture?: ReplyPicture;
}

/** A short list of 2 to 8 things to choose from. Each item has a link to its page and one "I prefer this" button. */
export interface ShortlistCard {
    kind: "shortlist";
    title?: string;
    items: ShortlistItem[];
    /** Offers "Ask {the Brick's name} to compare these {n}". */
    compare?: boolean;
}

export interface CompareColumn {
    title: string;
    source?: string;
    link?: string;
    picture?: ReplyPicture;
}

export interface CompareRow {
    label: string;
    /** One value for each column, in the columns' order. */
    values: string[];
}

/** Things side by side. `best` says in words which one and why; it is never shown by colour alone. */
export interface CompareCard {
    kind: "compare";
    title?: string;
    columns: CompareColumn[];
    rows: CompareRow[];
    best?: { column: number; reason: string };
}

export type StepState = "done" | "next" | "todo";

/** Steps with progress, read from a real goal. Read-only. */
export interface StepsCard {
    kind: "steps";
    title?: string;
    steps: { label: string; state: StepState }[];
}

/** Facts such as a booking, read from stored state. Read-only. */
export interface FactsCard {
    kind: "facts";
    title?: string;
    facts: { label: string; value: string }[];
    link?: string;
}

/** Named colours. A tap on one copies its code. */
export interface ColoursCard {
    kind: "colours";
    title?: string;
    colours: { name: string; hex: string }[];
}

/** One thing with a picture, a title and a caption. */
export interface FeatureCard {
    kind: "feature";
    title: string;
    caption?: string;
    source?: string;
    link?: string;
    picture?: ReplyPicture;
}

/** The icons a row can have. A fixed set drawn by the game. */
export type RowIcon = "link" | "room" | "app" | "file" | "person" | "place" | "info";

/** An icon and a label for each item. */
export interface RowsCard {
    kind: "rows";
    title?: string;
    rows: { icon: RowIcon; label: string; caption?: string; link?: string }[];
}

export type UniverseTarget = "room" | "app" | "file";

/**
 * A room, an App or a file of Universe, named by its id and drawn from Universe's own data. Its button hands over to the
 * game's own flow, which checks access again. `label` is its name for the plain version.
 */
export interface UniverseCard {
    kind: "universe";
    target: UniverseTarget;
    id: string;
    label: string;
    link?: string;
}

export type ReplyCard =
    | ShortlistCard
    | CompareCard
    | StepsCard
    | FactsCard
    | ColoursCard
    | FeatureCard
    | RowsCard
    | UniverseCard;

export type { ReplyCardKind };

/**
 * A piece of the body: its exact words, and the card that stands in for them. Put together in order, the `text` values
 * are the body to the letter, separators included.
 */
export interface ReplySegment {
    text: string;
    card?: ReplyCard;
}

/** What goes in the `universe.blocks` field. */
export interface ReplyBlocks {
    v: typeof REPLY_BLOCKS_VERSION;
    segments: ReplySegment[];
}
