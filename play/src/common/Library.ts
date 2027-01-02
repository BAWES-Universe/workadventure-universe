import { z } from "zod";
import { cardPreview } from "./ArtifactPictures";

/**
 * The team Library as it crosses the game boundary: what the browser may ask for, the Orbit route each question goes to and
 * what may come back. Orbit holds the Library and decides who is in it; the pusher names the person from their signed token,
 * so a browser can never say who it is. Ids go into Orbit's path, so only characters a uuid or a slug has are let through.
 */
export const LIBRARY_QUERY_MAX = 200;
export const SHELF_NAME_MAX = 60;

const ref = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const version = z.number().int().positive();

const rights = z.object({ add: z.boolean(), organize: z.boolean(), manage: z.boolean() });
export type LibraryRights = z.infer<typeof rights>;

const item = z.object({
    ...cardPreview,
    id: ref,
    universeId: ref,
    title: z.string(),
    kind: z.string(),
    makerName: z.string(),
    addedByName: z.string(),
    latestVersion: version,
    createdAt: z.string(),
    updatedAt: z.string(),
    withdrawn: z.boolean(),
    /** The Universe team removed it: only they can put it back. */
    removedByUniverse: z.object({ reason: z.string() }).optional(),
    // Its own maker took it out: adding it again brings it back
    removedByMaker: z.boolean().optional(),
    shelfIds: z.array(ref),
    mine: z.boolean().optional(),
    reports: z.number().int().positive().optional(),
});
export type LibraryItem = z.infer<typeof item>;

const itemVersion = z.object({
    number: version,
    title: z.string(),
    summary: z.string().nullable(),
    addedByName: z.string(),
    sourceVersion: version.nullable(),
    createdAt: z.string(),
});
export type LibraryVersion = z.infer<typeof itemVersion>;

export const libraryTeam = z.object({
    id: ref,
    name: z.string(),
    slug: z.string(),
    members: z.number().int().positive(),
    copy: z
        .object({
            itemId: ref,
            latestVersion: version,
            updatedAt: z.string(),
            sourceVersion: version.nullable(),
            mine: z.boolean(),
            // An Orbit from before the Library followed Publish says none of these three
            follows: z.boolean().optional(),
            behind: z.boolean().optional(),
            addedAt: z.string().optional(),
        })
        .optional(),
});
export type LibraryTeam = z.infer<typeof libraryTeam>;

const shelf = z.object({
    id: ref,
    kind: z.enum(["start_here", "collection"]),
    name: z.string(),
    itemCount: z.number().int().nonnegative(),
});
export type LibraryShelf = z.infer<typeof shelf>;

const opened = z.object({
    item,
    version: itemVersion.extend({
        url: z.string().url().nullable(),
        urlExpiresAt: z.string().optional(),
        content: z.string().nullable(),
    }),
    you: rights,
});
export type LibraryOpened = z.infer<typeof opened>;

const changed = z.object({ item });
const ok = z.object({}).passthrough();

type Body = Record<string, unknown>;

export interface LibraryRoute {
    body: z.ZodType<Body>;
    /** Orbit's path for this question; what goes into the path does not go into the body again. */
    path: (body: Body) => string;
    send: (body: Body) => Body;
    answer: z.ZodTypeAny;
}

function route<B extends z.ZodObject<z.ZodRawShape>>(
    body: B,
    path: (input: z.infer<B>) => string,
    send: (input: z.infer<B>) => Body,
    answer: z.ZodTypeAny
): LibraryRoute {
    return {
        body: body as unknown as z.ZodType<Body>,
        path: path as (body: Body) => string,
        send: send as (body: Body) => Body,
        answer,
    };
}

// The browser's IANA zone, so a team publish counts on the person's own day. It goes to Orbit in a header (Orbit refuses it as a
// field), so anything that is not shaped like a zone is left out, never a reason to refuse
const timeZone = z
    .string()
    .regex(/^[A-Za-z0-9_+/-]{1,100}$/)
    .optional()
    .catch(undefined);
const inTeam = z.object({ teamId: ref }).strict();
const onItem = z.object({ itemId: ref }).strict();
const onShelf = z.object({ shelfId: ref, itemId: ref }).strict();
const items = (itemId: string, action: string) => `items/${itemId}/${action}`;
const nothing = () => ({});

export const libraryRoutes: Record<string, LibraryRoute> = {
    teams: route(
        z.object({ artifactId: ref.optional() }).strict(),
        () => "teams",
        (b) => b,
        z.object({
            teams: z.array(libraryTeam),
            left: z.array(z.object({ id: ref, name: z.string(), items: z.number().int().positive() })),
        })
    ),
    list: route(
        inTeam.extend({
            query: z.string().max(LIBRARY_QUERY_MAX).optional(),
            shelfId: ref.optional(),
            offset: z.number().int().nonnegative().max(1_000_000).optional(),
            includeWithdrawn: z.boolean().optional(),
        }),
        () => "list",
        ({ teamId, ...rest }) => ({ universeId: teamId, ...rest }),
        z.object({ items: z.array(item), next: z.number().int().positive().nullable(), you: rights })
    ),
    shelves: route(
        inTeam,
        () => "shelves/list",
        ({ teamId }) => ({ universeId: teamId }),
        z.object({ shelves: z.array(shelf), you: rights })
    ),
    open: route(
        onItem.extend({ version: version.optional() }),
        (b) => items(b.itemId, "open"),
        (b) => (b.version ? { version: b.version } : {}),
        opened
    ),
    picture: route(
        onItem.extend({ version }).strict(),
        (b) => items(b.itemId, "picture"),
        (b) => ({ version: b.version }),
        z.object(cardPreview)
    ),
    versions: route(onItem, (b) => items(b.itemId, "versions"), nothing, z.object({ versions: z.array(itemVersion) })),
    check: route(
        inTeam.extend({ artifactId: ref, version }),
        () => "check",
        ({ teamId, ...rest }) => ({ universeId: teamId, ...rest }),
        z.object({
            action: z.enum(["add", "update", "none"]),
            reason: z.string().max(64).optional(),
            version,
            itemId: ref.optional(),
            teamVersion: version.optional(),
            you: rights,
        })
    ),
    add: route(
        // `follow`: only to an Orbit that answers the Share panel; one from before refuses a field it does not know
        inTeam.extend({ artifactId: ref, version, shelfId: ref.optional(), follow: z.boolean().optional(), timeZone }),
        () => "items",
        ({ teamId, timeZone: _zone, ...rest }) => ({ universeId: teamId, ...rest }),
        changed
    ),
    update: route(
        onItem.extend({ version, teamVersion: version.optional(), timeZone }),
        (b) => items(b.itemId, "update"),
        ({ itemId: _itemId, timeZone: _zone, ...rest }) => rest,
        changed
    ),
    // "Keep it updated": the item takes the published version now, and each one after
    follow: route(
        onItem.extend({ timeZone }),
        (b) => items(b.itemId, "follow"),
        nothing,
        z.object({ follows: z.literal(true) })
    ),
    withdraw: route(onItem, (b) => items(b.itemId, "withdraw"), nothing, ok),
    restore: route(onItem, (b) => items(b.itemId, "restore"), nothing, ok),
    report: route(onItem, (b) => items(b.itemId, "report"), nothing, ok),
    clearReports: route(onItem, (b) => items(b.itemId, "report/clear"), nothing, ok),
    createShelf: route(
        inTeam.extend({ name: z.string().min(1).max(SHELF_NAME_MAX) }),
        () => "shelves",
        ({ teamId, name }) => ({ universeId: teamId, name }),
        ok
    ),
    place: route(
        onShelf,
        (b) => `shelves/${b.shelfId}/place`,
        ({ itemId }) => ({ itemId }),
        ok
    ),
    unplace: route(
        onShelf,
        (b) => `shelves/${b.shelfId}/unplace`,
        ({ itemId }) => ({ itemId }),
        ok
    ),
    order: route(
        z.object({ shelfId: ref, itemIds: z.array(ref).max(200) }).strict(),
        (b) => `shelves/${b.shelfId}/order`,
        ({ itemIds }) => ({ itemIds }),
        ok
    ),
};
