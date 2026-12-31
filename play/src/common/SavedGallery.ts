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
const maker = z.object({
    handle: id,
    name: z.string(),
    bio: z.string(),
    // An Orbit from before one profile sends none
    links: z.array(z.object({ label: z.string(), url: z.string() })).optional(),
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
};
// The Showcase: one public page per universe. An entry is a work on Discover, named as Discover names it.
// Who sees something: the universe's members alone, or anyone. An older Orbit sends neither, and everything is for anyone.
const audience = z.enum(["anyone", "members"]);
// A members-only entry is its maker's own work at the version offered. It is opened through the Showcase (openEntry).
const showcaseEntry = entry.extend({ entryId: id, mine: z.boolean(), membersOnly: z.boolean().optional() });
const checking = z.enum(["checking", "needs_changes", "cant_verify"]).optional();
const offered = z.object({
    entryId: id,
    collectionId: id.nullable(),
    state: z.enum(["waiting", "declined"]),
    item: showcaseEntry,
});
const showcase = z.object({
    universeId: id,
    universeName: z.string(),
    // A private universe: the whole page is for its members
    membersOnly: z.boolean().optional(),
    open: z.boolean(),
    organiser: z.boolean(),
    intro: z.string(),
    // For organisers only: where the check of new words stands, and whether others still see earlier ones meanwhile.
    introState: checking,
    introEarlier: z.boolean().optional(),
    entries: z.array(showcaseEntry),
    collections: z.array(
        z.object({
            id,
            audience: audience.optional(),
            title: z.string(),
            intro: z.string(),
            state: checking,
            earlier: z.boolean().optional(),
            entryIds: z.array(id),
        })
    ),
    mine: z.array(offered),
    offered: z.array(offered),
});
const page1 = z.object({ showcase: showcase.nullable() });
const changedShowcase = z.object({ showcase: showcase.nullable(), createdId: id.optional() });
const universe = z.object({ universeId: id });
const entryTarget = universe.extend({ entryId: id });
const words = z.object({ title: id, intro: z.string() });
const arranged = { entries: z.array(id), removed: z.array(id) };
const format = z.enum(["page", "app", "markdown", "svg"]);
const opened = z.object({
    title: z.string(),
    kind: format,
    makerName: z.string(),
    version,
    // An address made for this one opening; a text document has none and is sent as its text
    url: z.string().url().nullable(),
    urlExpiresAt: z.string().optional(),
    content: z.string().nullable(),
});
// The person's work in Showcases they can no longer see
const leftEntry = z.object({
    universeId: id,
    universeName: z.string(),
    entryId: id,
    kind: z.enum(["artifact", "brick_template"]),
    title: z.string(),
    artifactKind: format.nullable(),
});
const candidate = entry.extend({ onDiscover: z.boolean().optional(), justYou: z.boolean().optional() });
const showcases = {
    // By the universe, or by the room a person stands in
    get: action(z.object({ universeId: id.optional(), roomUrl: z.string().max(2000).optional() }), page1, true),
    candidates: action(
        universe.extend({ collectionId: id.optional() }),
        z.object({ items: z.array(candidate), total: z.number().int().nonnegative() })
    ),
    open: action(universe, changedShowcase),
    close: action(universe, changedShowcase),
    save: action(universe.extend({ intro: z.string(), ...arranged, collections: z.array(id) }), changedShowcase),
    createCollection: action(
        universe.merge(words.partial({ intro: true })).extend({ audience: audience.optional() }),
        changedShowcase
    ),
    saveCollection: action(universe.merge(words).extend({ collectionId: id, ...arranged }), changedShowcase),
    deleteCollection: action(universe.extend({ collectionId: id }), changedShowcase),
    // `audience` and `version` are what the offer screen showed: Orbit refuses a choice that has changed since
    offer: action(
        universe
            .merge(subject)
            .extend({ collectionId: id.optional(), audience: audience.optional(), version: version.optional() }),
        changedShowcase
    ),
    // A maker moves their members-only work on to their newest version
    update: action(entryTarget, changedShowcase),
    openEntry: action(entryTarget, z.object({ opened })),
    left: action(empty, z.object({ left: z.array(leftEntry) })),
    answer: action(entryTarget.extend({ collectionId: id.nullable(), add: z.boolean() }), changedShowcase),
    takeBack: action(entryTarget, changedShowcase),
    takeOut: action(entryTarget, changedShowcase),
};
export type ShowcaseView = z.infer<typeof showcase>;
export type ShowcaseAudience = z.infer<typeof audience>;
export type ShowcaseOpened = z.infer<typeof opened>;
export type ShowcaseLeft = z.infer<typeof leftEntry>;
export type ShowcaseCandidate = z.infer<typeof candidate>;
export type ShowcaseEntry = z.infer<typeof showcaseEntry>;
export type ShowcaseOffered = z.infer<typeof offered>;
export type GalleryEndpoint = "collections" | "makers" | "showcases";
export type Subject = z.infer<typeof subject>;
export type Entry = z.infer<typeof entry>;
export type Collection = z.infer<typeof collection>;
export type Maker = z.infer<typeof maker>;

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
    const actions: Record<string, ReturnType<typeof action>> = { collections, makers, showcases }[endpoint];
    if (!Object.prototype.hasOwnProperty.call(actions, name)) return;
    const route = actions[name];
    if (!signedIn && !route.guest) return;
    const input = route.input.safeParse(args);
    if (!input.success) return;
    const output =
        endpoint === "collections" && name === "get" && !signedIn ? z.object({ collection: visible }) : route.output;
    return { body: { action: name, ...input.data }, output, chat: context.data };
}
