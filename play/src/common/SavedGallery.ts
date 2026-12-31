import { z } from "zod";
import { cardPreview } from "./ArtifactPictures";

// Only the gallery's public-facing fields cross the game boundary. Keep the
// action and answer paired so even a malformed public read cannot return me.
const id = z.string().min(1);
const subject = z.object({ kind: z.enum(["artifact", "brick_template"]), subjectId: id });
const version = z.number().int().positive();
const entry = subject.extend({
    version,
    title: z.string(),
    listingId: id.nullable(),
    // Which publication of the listing this is. Orbit wants it back, with the listing, to replace a public choice.
    epoch: version.nullable().optional(),
    artifactKind: z.enum(["page", "app", "markdown", "svg"]).nullable(),
    makerName: z.string().nullable(),
    makerHandle: id.nullable(),
    brickName: z.string().nullable(),
    // The picture beside the maker's name, and a template's public line under its title. An older Orbit sends neither.
    makerPicture: z.array(z.string()).optional(),
    ...cardPreview,
    reviewReplacement: z.boolean(),
    unavailable: z.boolean(),
    // Only the owner of a private collection is sent these: the version they saved, or a newer one they can open.
    savedVersion: version.optional(),
    newerVersion: version.optional(),
    // Sent to a signed-in viewer, so a card needs no request of its own.
    starred: z.boolean().optional(),
});
const collection = z.object({
    curated: z.boolean(),
    id,
    title: z.string(),
    intro: z.string(),
    state: z.enum(["private", "public", "checking", "needs_changes", "cant_verify"]),
    // Who made it: none for a Universe shelf, or for someone with no name to show.
    ownerName: z.string().nullable().optional(),
    ownerPicture: z.array(z.string()).optional(),
    entries: z.array(entry),
});
const item = z.object({ collection });
const many = z.object({ collections: z.array(collection) });
const visible = collection.extend({ state: z.literal("public") });
// One of a person's Bricks, as far as the person looking may see it
const brick = z.object({ id, name: z.string(), look: z.string().optional(), line: z.string().optional() });
const link = z.object({ label: z.string(), url: z.string() });
const maker = z.object({
    handle: id,
    name: z.string(),
    bio: z.string(),
    // An Orbit from before one profile sends none
    links: z.array(link).optional(),
    // Sent to someone signed in to the game: the Bricks they may already see, and for someone else's page who the maker
    // is to the friends list. Never sent to a guest or to the public web page.
    bricks: z.array(brick).optional(),
    person: z.string().optional(),
    picture: z.array(z.string()),
    items: z.array(entry),
    collections: z.array(visible),
    pin: z
        .object({
            ...cardPreview,
            artifactId: id,
            version,
            why: z.string().nullable(),
            title: z.string(),
            kind: z.string(),
        })
        .nullable(),
});
const page = z.object({ maker });
// Your own page: only ever answered to the person themselves
const creation = z.object({
    id,
    title: z.string(),
    kind: z.string(),
    version,
    botId: z.string(),
    botName: z.string(),
    openScope: z.string(),
    published: z.boolean(),
    // Something is published and the latest version is newer than it
    newer: z.boolean().optional(),
    discover: z
        .object({
            state: z.enum(["on_discover", "checking", "not_listed"]),
            shelf: z.object({ en: z.string(), ar: z.string() }).optional(),
            version: version.optional(),
        })
        .optional(),
    teams: z.array(z.string()),
    pin: z.object({ version, why: z.string() }).optional(),
});
const count = z.number().int().nonnegative();
const yours = z.object({
    yours: z.object({
        handle: id,
        name: z.string(),
        bio: z.string(),
        links: z.array(link),
        picture: z.array(z.string()),
        // Whether anyone else can open the page yet
        open: z.boolean(),
        // Their name is left off the pages they share
        nameOff: z.boolean(),
        bricks: z.array(brick.extend({ made: count })),
        items: z.array(creation),
        total: count,
        next: z.number().int().positive().nullable(),
    }),
});
const paging = z.object({
    offset: count.optional(),
    limit: z.number().int().min(1).max(30).optional(),
    bot: id.optional(),
    q: z.string().trim().min(1).max(100).optional(),
});
const profile = maker.pick({ handle: true, name: true, bio: true }).extend({ enabled: z.boolean() });
const settings = z.object({ profile: profile.nullable() });
const fields = z.object({ title: id, intro: z.string().optional() });
const target = z.object({ id });
const empty = z.object({});

function action(input: z.AnyZodObject, output: z.AnyZodObject, guest = false) {
    return { input: input.strict(), output, guest };
}
const collections = {
    mine: action(empty, many),
    curated: action(empty, z.object({ collections: z.array(visible) }), true),
    get: action(target, item, true),
    create: action(fields, item),
    rename: action(fields.merge(target), item),
    add: action(subject.merge(target).extend({ version }), item),
    remove: action(subject.merge(target), item),
    replace: action(
        subject.merge(target).extend({ version, listingId: id.optional(), epoch: version.optional() }),
        item
    ),
    reorder: action(target.extend({ order: z.array(subject.strict()) }), item),
    save: action(
        fields.merge(target).extend({
            entries: z.array(subject.extend({ add: z.boolean().optional() }).strict()),
            removed: z.array(subject.strict()),
        }),
        item
    ),
    publish: action(target, item),
    private: action(target, item),
    delete: action(target, z.object({ deleted: z.literal(true) })),
};
const makers = {
    // `me` and `save` are asked only by a game window opened before the profile form moved to Orbit
    me: action(empty, settings),
    save: action(profile, settings),
    get: action(z.object({ handle: id }), page, true),
    visit: action(z.object({ userId: id }), page, true),
    preview: action(empty, page),
    yours: action(paging, yours),
};
export type GalleryEndpoint = "collections" | "makers";
export type Subject = z.infer<typeof subject>;
export type Entry = z.infer<typeof entry>;
export type Collection = z.infer<typeof collection>;
export type Maker = z.infer<typeof maker>;
export type Creation = z.infer<typeof creation>;
export type Yours = z.infer<typeof yours>["yours"];
export type YoursRequest = z.infer<typeof paging>;

export function galleryRequest(endpoint: GalleryEndpoint, raw: unknown, signedIn: boolean) {
    const parsed = z.object({ action: id }).passthrough().safeParse(raw);
    if (!parsed.success) return;
    const { action: name, chat, ...args } = parsed.data;
    // As on an artifact open, a chat reference is only a hint. The pusher
    // checks actual presence and Orbit checks the artifact's original chat.
    const context = z
        .object({ kind: z.enum(["nearby", "dm"]), ref: z.string().min(1).max(255) })
        .strict()
        .optional()
        .safeParse(chat);
    if (!context.success || (context.data && (endpoint !== "collections" || name !== "add"))) return;
    const actions: Record<string, ReturnType<typeof action>> = endpoint === "collections" ? collections : makers;
    if (!Object.prototype.hasOwnProperty.call(actions, name)) return;
    const route = actions[name];
    if (!signedIn && !route.guest) return;
    const input = route.input.safeParse(args);
    if (!input.success) return;
    const output =
        endpoint === "collections" && name === "get" && !signedIn ? z.object({ collection: visible }) : route.output;
    return { body: { action: name, ...input.data }, output, chat: context.data };
}
