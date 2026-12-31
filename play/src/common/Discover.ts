import { z } from "zod";
import { cardPreview } from "./ArtifactPictures";

// Match Orbit's title, summary and identifier bounds. No page size is sent by the client.
export const SEARCH_MAX = 500;
export const REPORT_MAX = 300;
const id = z.string().min(1).max(255);
const kind = z.enum(["artifact", "brick_template"]);
const label = z.object({ en: z.string(), ar: z.string() });
// Shelves are the categories. `used` and `tags` say what has something listed; an older Orbit sends neither.
const shelf = z.object({
    id,
    slug: z.string(),
    label,
    artifactsOnly: z.boolean(),
    used: z.boolean().optional(),
    tags: z.array(z.string()).optional(),
});
export type Shelf = z.infer<typeof shelf>;
const tag = z.object({ slug: z.string(), group: z.string(), label });
export type Tag = z.infer<typeof tag>;
const tagGroup = z.object({ slug: z.string(), label });
export type TagGroup = z.infer<typeof tagGroup>;
const catalog = z.object({
    shelves: z.array(shelf),
    tags: z.array(tag).optional(),
    groups: z.array(tagGroup).optional(),
});
export type Catalog = z.infer<typeof catalog>;
export const TAGS_MAX = 5;
const tagSlug = z.string().min(1).max(64);

const format = z.enum(["app", "page", "markdown", "svg", "brick_template"]);
export type Format = z.infer<typeof format>;
const card = z.object({
    ...cardPreview,
    listingId: z.string(), // empty only for an openable, unlisted item in Starred
    kind,
    subjectId: id,
    version: z.number().int().positive(),
    listedAt: z.string(),
    shelfId: id.nullable(),
    secondShelfId: id.nullable().optional(),
    tags: z.array(z.string()).optional(),
    title: z.string(),
    artifactKind: z.enum(["app", "page", "markdown", "svg"]).nullable(),
    makerName: z.string().nullable(),
    makerHandle: z.string().nullable(),
    brickName: z.string().nullable(),
    starred: z.boolean(),
    // Public numbers: Orbit sends one only from five. An older Orbit sends none of these.
    stars: z.number().int().optional(),
    opened: z.number().int().optional(),
    made: z.number().int().optional(),
    isNew: z.boolean().optional(),
    own: z.boolean().optional(),
    // The viewer's star is in the public count. False is a private one from before counting.
    starCounted: z.boolean().optional(),
});
export type DiscoverCard = z.infer<typeof card>;

// Starred prefixes its cursor tie-breaker with the subject kind, as in Orbit pageFields.
const cursor = z
    .object({
        listedAt: z.string(),
        listingId: z
            .string()
            .min(1)
            .max(255 + "brick_template:".length),
    })
    .strict();
const page = z.object({ items: z.array(card), next: cursor.nullable() });
const place = z.object({ rank: z.number().int().positive(), shelfId: id, label });
const detail = z.object({
    item: card,
    collections: z.array(z.object({ id, title: z.string() })),
    place: place.optional(),
});
const rows = z.object({ trending: z.array(card), fresh: z.array(card), popular: z.array(card) });
export type Rows = z.infer<typeof rows>;
export const sorts = ["popular", "trending", "fresh"] as const;
export type Sort = (typeof sorts)[number];
const ranked = z.object({ items: z.array(card), next: z.number().int().nullable() });
export type Ranked = z.infer<typeof ranked>;
const count = z.number().int().optional();
// A maker's own numbers, for the maker only. A number under five is never sent.
const ownWork = z.object({
    card,
    nobody: z.boolean(),
    // When openings began to be counted, for work listed before then that is still under five
    since: z.string().optional(),
    stars: count,
    opened: count,
    copies: count,
    made: count,
    weeks: z.array(z.object({ start: z.string(), people: count })).optional(),
    usual: count,
    better: z.boolean().optional(),
    ahead: z.object({ tenths: z.number().int(), label }).optional(),
    place: place.optional(),
    fresh: z.boolean().optional(),
});
export type OwnWork = z.infer<typeof ownWork>;
const stats = z.object({ items: z.array(ownWork) });
const language = z.enum(["en", "ar"]).optional();
export type DiscoverPage = z.infer<typeof page>;
export type Cursor = z.infer<typeof cursor>;
export type Detail = z.infer<typeof detail>;
export const reportReasons = ["scam", "harassment", "sexual_violent", "copyright", "other"] as const;
export type Reason = (typeof reportReasons)[number];

const empty = z.object({}).strict();
const after = cursor.nullish();
const subject = z.object({ kind, subjectId: id });
export const browseRoutes = {
    shelves: { guest: true, body: empty, answer: catalog },
    page: {
        guest: true,
        body: z
            .object({
                shelf: id.optional(),
                search: z.string().max(SEARCH_MAX).optional(),
                after,
                format: format.optional(),
                tag: tagSlug.optional(),
            })
            .strict(),
        answer: page,
    },
    detail: {
        guest: true,
        body: z.union([z.object({ listingId: id }).strict(), subject.strict()]),
        answer: detail,
    },
    star: {
        guest: false,
        // `public` only goes to an Orbit that counts stars: an older one refuses a field it does not know
        body: subject.extend({ starred: z.boolean(), public: z.boolean().optional() }).strict(),
        answer: z.object({ starred: z.boolean(), starCounted: z.boolean().optional(), stars: count }),
    },
    rows: { guest: true, body: z.object({ language }).strict(), answer: rows },
    ranked: {
        guest: true,
        body: z
            .object({
                sort: z.enum(sorts),
                shelf: id.optional(),
                tag: tagSlug.optional(),
                offset: z.number().int().min(0).max(10_000).optional(),
                language,
            })
            .strict(),
        answer: ranked,
    },
    stats: { guest: false, body: empty, answer: stats },
    starred: { guest: false, body: z.object({ after }).strict(), answer: page },
    report: {
        guest: false,
        body: z
            .object({ listingId: id, reason: z.enum(reportReasons), text: z.string().max(REPORT_MAX).optional() })
            .strict(),
        answer: z.object({ reported: z.literal(true) }),
    },
    review: {
        guest: false,
        body: z.object({ itemId: id }).strict(),
        answer: z.object({ requested: z.literal(true) }),
    },
    measure: {
        guest: true,
        body: z.object({ listingId: id, action: z.enum(["impression", "open"]) }).strict(),
        answer: z.object({ ok: z.literal(true) }),
    },
};

const status = z.object({
    itemId: id.nullable(),
    on: z.boolean(),
    state: z.enum(["off", "not_listed", "checking", "on_discover", "needs_changes", "cant_verify"]),
    held: z.literal(true).optional(),
    version: z.number().int().positive().nullable(),
    reason: label.extend({ code: z.string() }).nullable(),
    shelf: z.object({
        chosen: id.nullable(),
        source: z.enum(["lock", "maker", "auto"]).nullable(),
        maker: z.object({ state: z.enum(["unanswered", "shelf", "none"]), shelfId: id.nullable() }),
        auto: id.nullable(),
        lock: z
            .object({
                state: z.enum(["shelf", "none"]),
                shelfId: id.nullable(),
                by: z.literal("universe"),
                at: z.string().nullable(),
            })
            .nullable(),
    }),
    second: z
        .object({
            chosen: id.nullable(),
            source: z.enum(["lock", "maker", "auto"]).nullable(),
            maker: z.object({ state: z.enum(["unanswered", "shelf", "none"]), shelfId: id.nullable() }),
            auto: id.nullable(),
        })
        .optional(),
    tags: z.object({ chosen: z.array(z.string()), source: z.enum(["maker", "auto"]).nullable() }).optional(),
});
export type DiscoverStatus = z.infer<typeof status>;
const answer = z.object({ discover: status });
export type DiscoverResult = z.infer<typeof answer>;
const shelfPick = z.union([z.literal("auto"), z.literal("none"), z.string().uuid()]);
const change = z
    .object({
        on: z.boolean().optional(),
        shelf: shelfPick.optional(),
        second: shelfPick.optional(),
        tags: z.union([z.literal("auto"), z.array(tagSlug).max(TAGS_MAX)]).optional(),
    })
    .strict()
    .refine((input) => Object.values(input).some((value) => value !== undefined));
export type DiscoverChange = z.infer<typeof change>;
// The copy route returns a new opening. Project only the new private card, never its file address or chat.
const copy = {
    body: z.object({ version: z.number().int().positive() }).strict(),
    answer: z.object({
        artifact: z.object({
            id: z.string().uuid(),
            version: z.literal(1),
            title: z.string(),
            kind: z.enum(["app", "page", "markdown", "svg"]),
            makerName: z.string(),
            openScope: z.enum(["me", "chat"]),
            chatKind: z.null(),
        }),
        you: z.object({ owner: z.literal(true) }),
    }),
};
export type PrivateCopy = z.infer<typeof copy.answer>;
export const memberRoutes = { discover: { body: change, answer }, "discover/status": { body: empty, answer }, copy };
