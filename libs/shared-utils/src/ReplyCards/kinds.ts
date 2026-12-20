export const REPLY_CARD_KINDS = [
    "shortlist",
    "compare",
    "steps",
    "facts",
    "colours",
    "feature",
    "rows",
    "universe",
] as const;
export type ReplyCardKind = (typeof REPLY_CARD_KINDS)[number];
export const PICTURE_SOURCES = ["page", "chat", "made", "universe"] as const;
export const STEP_STATES = ["done", "next", "todo"] as const;
export const ROW_ICONS = ["link", "room", "app", "file", "person", "place", "info"] as const;
export const UNIVERSE_TARGETS = ["room", "app", "file"] as const;
