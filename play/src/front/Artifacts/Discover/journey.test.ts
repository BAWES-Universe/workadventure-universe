/**
 * Discover end to end inside the game (H-J13): browse, a Brick template, saved work, a maker page and the Share flow.
 *
 * Everything the game owns is real here: the windows, the browser API clients, the pusher's Discover routes with their
 * request and answer contracts, and the HTTP between them. Only Orbit is a stand-in. It keeps its state in memory and
 * checks every request the way Orbit's own routes do (the game token, a strict body with the viewer, member-only routes),
 * so a field the game forgets to send, or an answer the pusher would drop, fails here. The windows that open an artifact
 * or a template sheet in the room are replaced by spies: they are outside Discover.
 */
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { z } from "zod";

const game = vi.hoisted(() => ({
    base: "",
    token: "omar",
    orbit: vi.fn(),
    openArtifact: vi.fn(),
    openTemplate: vi.fn(),
    showWindow: vi.fn(),
    signIn: vi.fn(),
    shared: vi.fn(),
    preview: vi.fn(),
    makeFromTemplate: vi.fn(),
    openBrickChat: vi.fn().mockResolvedValue(undefined),
    closeModal: vi.fn(),
}));

// Orbit, behind the pusher
vi.mock("axios", () => ({
    default: { post: game.orbit },
    isAxiosError: (error: unknown) => (error as { isAxiosError?: boolean } | null)?.isAxiosError === true,
}));
// The template sheet reads its preview on mount, which needs Svelte's browser runtime (as in TemplateScreens.test.ts)
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));
vi.mock("../../../pusher/services/SocketManager", () => ({ socketManager: {} }));
vi.mock("../../../pusher/services/JWTTokenManager", () => ({
    jwtTokenManager: {
        verifyJWTToken: (token: string) =>
            token === "guest" ? { identifier: "visitor" } : { identifier: token, accessToken: "signed-in" },
    },
}));
vi.mock("../../../pusher/enums/EnvironmentVariable", () => ({
    ADMIN_API_URL: "https://orbit.example",
    ADMIN_API_TOKEN: "game-token",
}));

// The browser side
vi.mock("../../Enum/ComputedConst", () => ({
    get ABSOLUTE_PUSHER_URL() {
        return game.base;
    },
}));
vi.mock("../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.example/" }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: {
        isLogged: () => game.token !== "guest",
        storedTokenIsAccounts: () => game.token !== "guest",
        getLocalUser: () => ({ uuid: game.token }),
        getAuthToken: () => game.token,
    },
}));
vi.mock("../../Connection/ConnectionManager", () => ({ connectionManager: { goToSignIn: game.signIn } }));
vi.mock("../../../i18n/i18n-svelte", async () => {
    const { writable, derived } = await import("svelte/store");
    const { i18nObject } = await import("../../../i18n/i18n-util");
    const { loadLocale } = await import("../../../i18n/i18n-util.sync");
    const locale = writable("en-US");
    loadLocale("en-US");
    const LL = derived(locale, () => i18nObject("en-US"));
    return { default: LL, LL, locale, setLocale: locale.set };
});
vi.mock("../openArtifact", () => ({ openArtifactFromCard: game.openArtifact }));
vi.mock("../openYourArtifacts", () => ({ openYourArtifacts: game.showWindow }));
vi.mock("../../Chat/Bricks/Templates/OpenTemplates", () => ({ openTemplateSheet: game.openTemplate }));
vi.mock("../chatArtifactsList", () => ({ yourArtifactsList: () => writable({ artifacts: [] }) }));
vi.mock("../DailyPublishing/api", () => ({ loadPersonal: vi.fn().mockRejectedValue(new Error("not part of this")) }));
vi.mock("../DailyPublishing/window", () => ({ showSharingResult: game.shared }));
// The template sheet reads its preview from the bot server, not from Discover
vi.mock("../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { getTemplatePreview: game.preview },
}));
vi.mock("svelte-modals", () => ({ closeModal: game.closeModal, closeAllModals: vi.fn(), openModal: vi.fn() }));
vi.mock("../../Chat/ChatSheetStore", () => ({ restoreChatAfterFile: vi.fn() }));
vi.mock("../../Chat/openChat", () => ({ openChat: vi.fn() }));
vi.mock("../../Stores/WindowInFrontStore", () => ({ windowInFrontStore: writable("window") }));
vi.mock("../../Chat/Bricks/MyBricksStore", () => ({ makeMyBrickFromTemplate: game.makeFromTemplate }));
vi.mock("../../Chat/Bricks/BrickChat", () => ({ openBrickChat: game.openBrickChat }));
vi.mock("../../Chat/Bricks/Templates/OpenBrick", () => ({ openBrickPage: vi.fn() }));
vi.mock("../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: vi.fn() } }));

import { ArtifactController } from "../../../pusher/controllers/ArtifactController";
import { discoverWords } from "../../../i18n/discover";
import { discoverWords as shareWords } from "../../../i18n/discoverShare";
import { savedWords } from "../../../i18n/savedGallery";
import TemplateSheet from "../../Chat/Bricks/Templates/TemplateSheet.svelte";
import GalleryWindow from "./GalleryWindow.svelte";
import OpenActions from "./OpenActions.svelte";
import DiscoverShare from "./DiscoverShare.svelte";
import { discoverShare } from "./shareState";
import { destination, openBrickTemplates } from "./open";

const words = discoverWords("en-US");
const share = shareWords("en-US");
const saved = savedWords("en-US");

// ---------------------------------------------------------------------------------------------------------------------
// Orbit stand-in. Ids look like Orbit's: shelves, artifacts and collections are uuids, "new" is Orbit's own first shelf.
// ---------------------------------------------------------------------------------------------------------------------
const GAMES = "6b0f9a52-1c55-4f1e-9b44-6f3f8d8c0a01";
const QUIZ = "2c1d5e7a-3b4f-4a6e-8d9c-0a1b2c3d4e01";
const TEMPLATE = "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b01";
const MEETUP = "4a3b2c1d-0e9f-4876-8543-210fedcba901";
const ARCADE = "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2901";

const viewer = z
    .object({
        person: z.object({ signedIn: z.boolean(), identifier: z.string() }).strict(),
        inChat: z.boolean(),
        chat: z
            .object({ kind: z.enum(["nearby", "dm"]), ref: z.string() })
            .strict()
            .optional(),
    })
    .strict();
const targetFields = { kind: z.enum(["artifact", "brick_template"]), subjectId: z.string().min(1).max(255) };
const after = z
    .object({ listedAt: z.string().datetime(), listingId: z.string().min(1) })
    .strict()
    .nullish();
// Orbit's request bodies (app/api/discover/*, app/api/artifacts/[id]/*, lib/discover-gallery.ts), strict like Orbit's
const orbitBodies: Record<string, z.ZodTypeAny> = {
    "discover/shelves": z.object({ viewer }).strict(),
    "discover/page": z
        .object({
            viewer,
            after,
            limit: z.number().optional(),
            shelf: z.string().default("new"),
            format: z.enum(["app", "page", "svg", "markdown", "brick_template"]).optional(),
            search: z.string().trim().max(500).optional(),
        })
        .strict(),
    "discover/detail": z.union([
        z.object({ viewer, listingId: z.string() }).strict(),
        z.object({ viewer, ...targetFields }).strict(),
    ]),
    "discover/star": z.object({ viewer, ...targetFields, starred: z.boolean() }).strict(),
    "discover/starred": z.object({ viewer, after, limit: z.number().optional() }).strict(),
    "discover/measure": z.object({ viewer, listingId: z.string(), action: z.enum(["impression", "open"]) }).strict(),
    discover: z
        .object({
            viewer,
            on: z.boolean().optional(),
            shelf: z.union([z.enum(["auto", "none"]), z.string().uuid()]).optional(),
        })
        .strict(),
    "discover/status": z.object({ viewer }).strict(),
    copy: z.object({ viewer, version: z.number().int().positive() }).strict(),
    collections: z.object({ viewer, action: z.string() }).passthrough(),
    makers: z.object({ viewer, action: z.string() }).passthrough(),
};
const MEMBER_ONLY = new Set(["discover/star", "discover/starred", "discover", "discover/status", "copy"]);

type Listing = {
    listingId: string;
    kind: "artifact" | "brick_template";
    subjectId: string;
    version: number;
    listedAt: string;
    shelfId: string | null;
    title: string;
    artifactKind: "app" | "page" | "markdown" | "svg" | null;
    maker: string;
    brickName: string | null;
    picked: boolean;
};
type Share = { owner: string; on: boolean; checked: boolean; version: number; shelf: "auto" | "none" | string };
type OrbitCollection = { id: string; owner: string | null; title: string; intro: string; items: Listing[] };
const makers: Record<string, { name: string; handle: string; bio: string }> = {
    sara: { name: "Sara", handle: "sara", bio: "I make small games." },
};

class FakeOrbit {
    listings: Listing[] = [
        {
            listingId: "listing-quiz",
            kind: "artifact",
            subjectId: QUIZ,
            version: 3,
            listedAt: "2026-12-18T09:00:00.000Z",
            shelfId: GAMES,
            title: "Pixel Quiz",
            artifactKind: "app",
            maker: "sara",
            brickName: "Scout",
            picked: false,
        },
        {
            listingId: "listing-template",
            kind: "brick_template",
            subjectId: TEMPLATE,
            version: 2,
            listedAt: "2026-12-17T09:00:00.000Z",
            shelfId: null,
            title: "Quiz night host",
            artifactKind: null,
            maker: "sara",
            brickName: "Quiz night host",
            picked: true,
        },
    ];
    stars = new Map<string, string[]>();
    collections: OrbitCollection[] = [
        { id: ARCADE, owner: null, title: "Friday Arcade", intro: "Quick games for Friday night.", items: [] },
    ];
    shares = new Map<string, Share>([
        [MEETUP, { owner: "sara", on: false, checked: false, version: 2, shelf: "auto" }],
    ]);
    requests: { path: string; body: Record<string, unknown> }[] = [];
    copies = 0;

    constructor() {
        this.collections[0].items = [this.listings[0]];
    }

    sent(path: string) {
        return this.requests.filter((request) => request.path === path).map(({ body }) => body);
    }

    /** The automatic check of Sara's page passes. */
    pass(id: string) {
        const item = this.shares.get(id);
        if (!item?.on) throw new Error("Nothing is being checked");
        item.checked = true;
        this.syncListing(id);
    }

    /** The maker publishes a new version; its listing leaves until that version passes the check. */
    republish(subjectId: string, version: number) {
        const listing = this.listings.find((row) => row.subjectId === subjectId);
        if (listing) listing.version = version;
    }

    handle(url: string, raw: Record<string, unknown>, config: { headers?: Record<string, string> }) {
        if (config.headers?.Authorization !== "game-token") return this.fail(401);
        const path = url.replace("https://orbit.example/api/", "");
        const artifact = /^artifacts\/([^/]+)\/(.+)$/.exec(path);
        const route = artifact ? artifact[2] : path;
        const schema = orbitBodies[route];
        if (!schema) throw new Error("Orbit has no route " + path);
        const parsed = schema.safeParse(raw);
        if (!parsed.success) return this.fail(400);
        const body = parsed.data as Record<string, unknown> & { viewer: z.infer<typeof viewer> };
        this.requests.push({ path: route, body });
        const person = body.viewer.person;
        const user = person.signedIn ? person.identifier : null;
        if (MEMBER_ONLY.has(route) && !user) return this.fail(403);
        if (artifact) return this.artifactRoute(route, decodeURIComponent(artifact[1]), body, user as string);
        if (route === "collections") return this.collection(body, user);
        if (route === "makers") return this.maker(body);
        return this.discover(route, body, user);
    }

    private fail(status: number): never {
        throw Object.assign(new Error("Orbit said " + status), { isAxiosError: true, response: { status } });
    }

    private card(listing: Listing, user: string | null) {
        const maker = makers[listing.maker];
        return {
            listingId: listing.listingId,
            kind: listing.kind,
            subjectId: listing.subjectId,
            version: listing.version,
            listedAt: listing.listedAt,
            shelfId: listing.shelfId,
            title: listing.title,
            artifactKind: listing.artifactKind,
            makerName: maker?.name ?? "A Universe member",
            makerHandle: maker?.handle ?? null,
            brickName: listing.brickName,
            starred: !!user && (this.stars.get(user) ?? []).includes(listing.kind + ":" + listing.subjectId),
        };
    }

    private entry(listing: Listing) {
        const { kind, subjectId, version, title, listingId, artifactKind, makerName, makerHandle, brickName } =
            this.card(listing, null);
        const card = { kind, subjectId, version, title, listingId, artifactKind, makerName, makerHandle, brickName };
        return { ...card, reviewReplacement: false, unavailable: false };
    }

    private discover(route: string, body: Record<string, unknown>, user: string | null) {
        const live = [...this.listings].sort((a, b) => b.listedAt.localeCompare(a.listedAt));
        switch (route) {
            case "discover/shelves":
                return {
                    shelves: [
                        { id: "new", slug: "new", label: { en: "New", ar: "جديد" }, artifactsOnly: false },
                        { id: GAMES, slug: "games", label: { en: "Games", ar: "ألعاب" }, artifactsOnly: true },
                    ],
                };
            case "discover/page": {
                const { shelf, search, format } = body as { shelf: string; search?: string; format?: string };
                const items = live.filter(
                    (row) =>
                        (shelf === "new" || (shelf === "picks" ? row.picked : row.shelfId === shelf)) &&
                        (!search || row.title.toLowerCase().includes(search.toLowerCase())) &&
                        (!format || (format === "brick_template" ? row.kind === format : row.artifactKind === format))
                );
                return { items: items.map((row) => this.card(row, user)), next: null };
            }
            case "discover/detail": {
                const listing =
                    "listingId" in body
                        ? live.find((row) => row.listingId === body.listingId)
                        : live.find((row) => row.kind === body.kind && row.subjectId === body.subjectId);
                if (!listing) return this.fail(404);
                const collections = this.collections
                    .filter((collection) => collection.items.includes(listing) && !collection.owner)
                    .map(({ id, title }) => ({ id, title }));
                return { item: this.card(listing, user), collections };
            }
            case "discover/star": {
                const key = body.kind + ":" + body.subjectId;
                if (!live.some((row) => row.kind + ":" + row.subjectId === key)) return this.fail(404);
                const mine = (this.stars.get(user as string) ?? []).filter((star) => star !== key);
                this.stars.set(user as string, body.starred ? [key, ...mine] : mine);
                return { starred: body.starred };
            }
            case "discover/starred": {
                const keys = this.stars.get(user as string) ?? [];
                const rows = keys.flatMap((key) => live.filter((row) => row.kind + ":" + row.subjectId === key));
                return { items: rows.map((row) => this.card(row, user)), next: null };
            }
            case "discover/measure":
                return { ok: true };
        }
        throw new Error("Unhandled " + route);
    }

    private status(id: string) {
        const item = this.shares.get(id);
        if (!item) return this.fail(404);
        const shelfId = item.shelf === "auto" ? GAMES : item.shelf === "none" ? null : item.shelf;
        const listed = item.on && item.checked;
        return {
            discover: {
                itemId: "item-" + id,
                on: item.on,
                state: !item.on ? "off" : listed ? "on_discover" : "checking",
                version: item.on ? item.version : null,
                reason: null,
                shelf: {
                    chosen: listed ? shelfId : null,
                    source: listed ? (item.shelf === "auto" ? "auto" : "maker") : null,
                    maker:
                        item.shelf === "auto"
                            ? { state: "unanswered", shelfId: null }
                            : item.shelf === "none"
                            ? { state: "none", shelfId: null }
                            : { state: "shelf", shelfId: item.shelf },
                    auto: GAMES,
                    lock: null,
                },
            },
        };
    }

    private syncListing(id: string) {
        const item = this.shares.get(id);
        this.listings = this.listings.filter((row) => row.subjectId !== id);
        if (!item?.on || !item.checked) return;
        this.listings.push({
            listingId: "listing-" + id,
            kind: "artifact",
            subjectId: id,
            version: item.version,
            listedAt: "2026-12-19T09:00:00.000Z",
            shelfId: item.shelf === "auto" ? GAMES : item.shelf === "none" ? null : item.shelf,
            title: "Summer meetup",
            artifactKind: "page",
            maker: item.owner,
            brickName: null,
            picked: false,
        });
    }

    private artifactRoute(route: string, id: string, body: Record<string, unknown>, user: string) {
        if (route === "copy") {
            const listing = this.listings.find((row) => row.kind === "artifact" && row.subjectId === id);
            if (!listing) return this.fail(404);
            if (listing.version !== body.version) return this.fail(409);
            this.copies++;
            return {
                artifact: {
                    id: "0d1c2b3a-4958-4776-8594-a3b2c1d0e9f" + this.copies,
                    version: 1,
                    title: listing.title,
                    kind: listing.artifactKind,
                    makerName: "Omar",
                    openScope: "me",
                    chatKind: null,
                },
                you: { owner: true },
            };
        }
        const item = this.shares.get(id);
        if (!item || item.owner !== user) return this.fail(404);
        if (route === "discover") {
            if (body.on !== undefined) {
                item.on = body.on as boolean;
                item.checked = false;
            }
            if (body.shelf !== undefined) item.shelf = body.shelf as string;
            this.syncListing(id);
        }
        return this.status(id);
    }

    private collection(body: Record<string, unknown>, user: string | null) {
        const view = (collection: OrbitCollection) => ({
            collection: {
                curated: !collection.owner,
                id: collection.id,
                title: collection.title,
                intro: collection.intro,
                state: collection.owner ? "private" : "public",
                entries: collection.items.map((listing) => this.entry(listing)),
            },
        });
        const find = (id: unknown) => {
            const found = this.collections.find((c) => c.id === id && (c.owner === null || c.owner === user));
            return found ?? this.fail(404);
        };
        switch (body.action) {
            case "curated":
                return { collections: this.collections.filter((c) => !c.owner).map((c) => view(c).collection) };
            case "mine":
                if (!user) return this.fail(404);
                return { collections: this.collections.filter((c) => c.owner === user).map((c) => view(c).collection) };
            case "get":
                return view(find(body.id));
            case "create": {
                if (!user) return this.fail(404);
                const created = {
                    id: "c0ffee00-0000-4000-8000-00000000000" + this.collections.length,
                    owner: user,
                    title: typeof body.title === "string" ? body.title : "",
                    intro: typeof body.intro === "string" ? body.intro : "",
                    items: [],
                };
                this.collections.push(created);
                return view(created);
            }
            case "add":
            case "remove": {
                const collection = find(body.id);
                if (collection.owner !== user) return this.fail(404);
                const listing = this.listings.find((row) => row.kind === body.kind && row.subjectId === body.subjectId);
                if (!listing) return this.fail(404);
                if (body.action === "add" && listing.version !== body.version) return this.fail(409);
                collection.items =
                    body.action === "add"
                        ? [...collection.items.filter((row) => row !== listing), listing]
                        : collection.items.filter((row) => row !== listing);
                return view(collection);
            }
        }
        throw new Error("Unhandled collection action " + String(body.action));
    }

    private maker(body: Record<string, unknown>) {
        if (body.action !== "get") throw new Error("Unhandled maker action " + String(body.action));
        const maker = Object.values(makers).find((one) => one.handle === body.handle);
        if (!maker) return this.fail(404);
        const items = this.listings.filter((row) => makers[row.maker] === maker).map((row) => this.entry(row));
        return { maker: { ...maker, picture: [], items, collections: [], pin: null } };
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The game server, on a real local port
// ---------------------------------------------------------------------------------------------------------------------
const app = express();
app.use(express.json());
new ArtifactController(app);
const server = createServer(app);
let orbit: FakeOrbit;

beforeAll(async () => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local port");
    game.base = `http://127.0.0.1:${address.port}/`;
});
afterAll(() => {
    server.close();
});

let target: HTMLElement;
let views: { $destroy(): void }[] = [];
beforeEach(() => {
    orbit = new FakeOrbit();
    // A refusal thrown by the stand-in becomes a rejected request, as from axios
    game.orbit.mockImplementation((url: string, body: Record<string, unknown>, config: never) => {
        try {
            return Promise.resolve({ data: orbit.handle(url, body, config) });
        } catch (error) {
            return Promise.reject(error instanceof Error ? error : new Error("Orbit failed"));
        }
    });
    game.token = "omar";
    sessionStorage.clear();
    target = document.createElement("div");
    target.className = "list";
    document.body.appendChild(target);
});
afterEach(() => {
    for (const view of views) view.$destroy();
    views = [];
    destination.set(undefined);
    target.remove();
    document.body.innerHTML = "";
    vi.clearAllMocks();
});

const text = () => document.body.textContent ?? "";
const shows = (line: string) => vi.waitFor(() => expect(text()).toContain(line), { interval: 5, timeout: 2000 });
const gone = (line: string) => vi.waitFor(() => expect(text()).not.toContain(line), { interval: 5, timeout: 2000 });
function buttons(name: string) {
    return Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
        (node) =>
            node.dataset.testid === name ||
            node.getAttribute("aria-label") === name ||
            node.textContent
                ?.replace(/\s+/g, " ")
                .replace(/^＋\s*/, "")
                .trim() === name
    );
}
async function press(name: string, index = 0) {
    await vi.waitFor(() => expect(buttons(name)[index]?.disabled, name).toBe(false), { interval: 5, timeout: 2000 });
    buttons(name)[index].click();
    await tick();
}
/** The card whose title is `title`, and a button inside it. */
function card(title: string) {
    const found = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="discoverCard"]')).find((node) =>
        node.querySelector("strong")?.textContent?.includes(title)
    );
    if (!found) throw new Error("No card " + title);
    return found;
}
async function onCard(title: string, testid: string) {
    // The server can finish a write before the response reaches the card (e.g. Undo then Star again).
    const node = await vi.waitFor(
        () => {
            const button = card(title).querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`);
            if (!button) throw new Error(`No ${testid} on ${title}`);
            expect(button.disabled, testid).toBe(false);
            return button;
        },
        { interval: 5, timeout: 2000 }
    );
    node.click();
    await tick();
}
const titles = () =>
    Array.from(document.querySelectorAll('[data-testid="discoverCard"] strong'), (node) => node.textContent?.trim());
async function search(value: string) {
    const input = document.querySelector<HTMLInputElement>('[data-testid="discoverSearch"]');
    if (!input) throw new Error("No search");
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await tick();
    input.form?.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
}
async function openGallery() {
    views.push(new GalleryWindow({ target, props: { visible: true } }));
    await press("Discover");
}
const asked = (person: string) => ({ person: { signedIn: person !== "visitor", identifier: person }, inChat: false });

describe("Discover, end to end in the game", () => {
    it("browses shelves, Picks and search through the game server, and opens only the version still listed", async () => {
        await openGallery();
        await shows("Pixel Quiz");
        await shows(words.picks);
        expect(orbit.sent("discover/page")).toEqual(
            expect.arrayContaining([
                { viewer: asked("omar"), shelf: "new" },
                { viewer: asked("omar"), shelf: "picks" },
            ])
        );

        await press("Games");
        await vi.waitFor(() => expect(titles()).toEqual(["Pixel Quiz"]), { interval: 5, timeout: 2000 });
        expect(orbit.sent("discover/page").at(-1)).toEqual({ viewer: asked("omar"), shelf: GAMES });
        await shows(words.gameTemplates);

        await search("quiz");
        await vi.waitFor(() => expect(titles()).toEqual(["Pixel Quiz", "Quiz night host"]), {
            interval: 5,
            timeout: 2000,
        });
        await press(words.templates);
        await vi.waitFor(() => expect(titles()).toEqual(["Quiz night host"]), { interval: 5, timeout: 2000 });
        expect(orbit.sent("discover/page").at(-1)).toEqual({
            viewer: asked("omar"),
            shelf: "new",
            search: "quiz",
            format: "brick_template",
        });

        await press(words.all);
        await onCard("Pixel Quiz", "discoverOpen");
        await vi.waitFor(() => expect(game.openArtifact).toHaveBeenCalledOnce());
        expect(game.openArtifact).toHaveBeenCalledWith(
            { id: QUIZ, title: "Pixel Quiz", kind: "app", version: 3, maker: "Scout" },
            undefined
        );
        await vi.waitFor(() =>
            expect(orbit.sent("discover/measure")).toContainEqual({
                viewer: asked("omar"),
                listingId: "listing-quiz",
                action: "open",
            })
        );

        // Sara publishes again while Omar still sees version 3: the tap never opens the new version under the old card
        orbit.republish(QUIZ, 4);
        await onCard("Pixel Quiz", "discoverOpen");
        await shows(words.gone);
        expect(game.openArtifact).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(titles()).not.toContain("Pixel Quiz"));
    });

    it("opens a listed Brick template in its Discover sheet, and not a version replaced since the listing", async () => {
        await openGallery();
        await shows("Pixel Quiz");
        openBrickTemplates();
        await vi.waitFor(() => expect(titles()).toEqual(["Quiz night host"]));
        expect(orbit.sent("discover/page").at(-1)).toEqual({
            viewer: asked("omar"),
            shelf: "new",
            format: "brick_template",
        });
        await onCard("Quiz night host", "discoverOpen");
        await vi.waitFor(() =>
            expect(game.openTemplate).toHaveBeenCalledWith(TEMPLATE, { version: 2, guest: undefined })
        );
        const preview = (version: number) => ({
            template: {
                id: TEMPLATE,
                brickId: "brick-quiz",
                name: "Quiz night host",
                description: "Runs a quiz night",
                look: "brick-violet",
                firstThing: "Host a five-question round",
                maker: { name: "Sara" },
                version,
                starred: false,
                mine: false,
                instructions: "You host quiz nights.",
                needs: [],
                setupRequired: false,
                routines: [],
            },
        });
        game.preview.mockResolvedValue(preview(2));
        const [templateId, discover] = game.openTemplate.mock.calls[0];
        const sheet = document.createElement("div");
        document.body.appendChild(sheet);
        views.push(new TemplateSheet({ target: sheet, props: { isOpen: true, templateId, discover } }));
        await vi.waitFor(() => expect(sheet.querySelector('[data-testid="discoverTemplate"]')).not.toBeNull(), {
            interval: 5,
            timeout: 2000,
        });
        expect(sheet.textContent).toContain("Quiz night host");
        expect(sheet.textContent).toContain("By Sara");
        expect(sheet.textContent).toContain("Host a five-question round");

        game.makeFromTemplate.mockResolvedValue({
            brick: { id: "made" },
            used: { view: { setup: { setupRequired: false } }, routinesAdded: 0, routinesLeftOut: 0 },
        });
        sheet.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
        await vi.waitFor(() => expect(game.openBrickChat).toHaveBeenCalledWith("made"));
        expect(game.makeFromTemplate).toHaveBeenCalledWith(TEMPLATE, "Quiz night host", true, 2);

        // Replaced after the listing check: the sheet says it is gone instead of showing another version
        game.preview.mockResolvedValue(preview(3));
        const later = document.createElement("div");
        document.body.appendChild(later);
        views.push(new TemplateSheet({ target: later, props: { isOpen: true, templateId, discover } }));
        await vi.waitFor(() => expect(game.preview).toHaveBeenCalledTimes(2));
        await tick();
        await vi.waitFor(() => expect(later.querySelector("form")?.textContent?.trim()).toBeTruthy());
        expect(later.querySelector('[data-testid="discoverTemplate"]')).toBeNull();
        expect(later.querySelector('[data-testid="templateCreate"]')).toBeNull();
    });

    it("keeps work: a private star with Undo, Starred in Yours, a private collection and a curated one", async () => {
        await openGallery();
        await onCard("Pixel Quiz", "discoverMenu");
        await onCard("Pixel Quiz", "discoverStar");
        await shows(words.starred);
        expect(orbit.sent("discover/star")).toEqual([
            { viewer: asked("omar"), kind: "artifact", subjectId: QUIZ, starred: true },
        ]);
        expect(orbit.stars.get("omar")).toEqual(["artifact:" + QUIZ]);

        await press("discoverUndo");
        await vi.waitFor(() => expect(orbit.stars.get("omar")).toEqual([]));
        await onCard("Pixel Quiz", "discoverMenu");
        await onCard("Pixel Quiz", "discoverStar");
        await vi.waitFor(() => expect(orbit.stars.get("omar")).toEqual(["artifact:" + QUIZ]));

        // Add to a new private collection from the same menu
        await onCard("Pixel Quiz", "discoverMenu");
        await onCard("Pixel Quiz", "collectionAdd");
        await press(saved.newCollection);
        const title = document.querySelector<HTMLInputElement>("dialog form input");
        if (!title) throw new Error("No collection form");
        title.value = "Game night";
        title.dispatchEvent(new Event("input"));
        await tick();
        document
            .querySelector<HTMLFormElement>("dialog form")
            ?.dispatchEvent(new Event("submit", { cancelable: true }));
        await vi.waitFor(() =>
            expect(orbit.collections.find((c) => c.owner === "omar")?.items.map((row) => row.title)).toEqual([
                "Pixel Quiz",
            ])
        );
        expect(orbit.sent("collections").filter((body) => body.action === "add")).toEqual([
            {
                viewer: asked("omar"),
                action: "add",
                id: expect.any(String),
                kind: "artifact",
                subjectId: QUIZ,
                version: 3,
            },
        ]);
        await press(saved.done);

        // Yours: Starred and Your collections above Omar's own things
        await press("Yours");
        await vi.waitFor(() => expect(titles()).toContain("Pixel Quiz"), { interval: 5, timeout: 2000 });
        await shows(saved.starred);
        await shows("Game night");
        await press("myCollections");
        await shows(saved.yourCollections);
        await shows("Game night");

        // A curated collection on Discover home
        await press("savedBack");
        await press("Discover");
        await press("curatedCollection");
        await shows("Friday Arcade");
        await shows("Quick games for Friday night.");
        expect(orbit.sent("collections").at(-1)).toEqual({ viewer: asked("omar"), action: "get", id: ARCADE });
    });

    it("opens the maker page from a card and lets a guest browse without keeping anything", async () => {
        await openGallery();
        await onCard("Pixel Quiz", "discoverMakerName");
        await shows("I make small games.");
        expect(document.querySelector('[data-testid="publicMaker"]')).not.toBeNull();
        expect(orbit.sent("makers")).toEqual([{ viewer: asked("omar"), action: "get", handle: "sara" }]);
        const profile = Array.from(document.querySelectorAll<HTMLAnchorElement>("a")).find(
            (link) => link.textContent?.trim() === saved.profile
        );
        expect(profile?.href).toBe("https://orbit.example/makers/sara");
        const page = document.querySelector('[data-testid="publicMaker"]');
        await vi.waitFor(() =>
            expect(
                Array.from(page?.querySelectorAll('[data-testid="discoverCard"] strong') ?? [], (n) => n.textContent)
            ).toEqual(["Pixel Quiz", "Quiz night host"])
        );

        views.forEach((view) => view.$destroy());
        views = [];
        target.innerHTML = "";
        game.token = "guest";
        await openGallery();
        await shows("Pixel Quiz");
        expect(orbit.sent("discover/page").at(-1)?.viewer).toEqual(asked("visitor"));
        await onCard("Pixel Quiz", "discoverMenu");
        await onCard("Pixel Quiz", "discoverStar");
        await press("discoverSignIn");
        expect(orbit.sent("discover/star")).toEqual([]);
        await vi.waitFor(() => expect(game.signIn).toHaveBeenCalledOnce());
    });

    it("makes a private copy of the open version from the artifact window menu", async () => {
        views.push(new OpenActions({ target, props: { id: QUIZ, version: 3, canCopy: true } }));
        await press("discoverCopy");
        await vi.waitFor(() => expect(game.openArtifact).toHaveBeenCalledOnce());
        expect(orbit.sent("copy")).toEqual([{ viewer: asked("omar"), version: 3 }]);
        expect(game.openArtifact).toHaveBeenCalledWith(
            {
                id: "0d1c2b3a-4958-4776-8594-a3b2c1d0e9f1",
                title: "Pixel Quiz",
                version: 1,
                kind: "app",
                maker: "Omar",
            },
            undefined
        );
    });

    it("lists a published page through Share, follows the check, and others find it only while it is listed", async () => {
        game.token = "sara";
        const controller = discoverShare(MEETUP);
        const publication = { kind: "published", version: 2, at: "2026-12-19T08:00:00.000Z", changes: false } as const;
        controller.connect(true, publication, "en-US");
        const sheet = new DiscoverShare({
            target,
            props: { controller, publication, publishedAt: "Today", publicTitle: "Summer meetup", changing: false },
        });
        views.push(sheet);
        await vi.waitFor(() => expect(document.querySelector('[data-testid="discoverChoice"]')).not.toBeNull());
        expect(orbit.sent("discover/status")).toEqual([{ viewer: asked("sara") }]);

        await press("discoverChoice");
        await shows(share.question);
        expect(orbit.sent("discover")).toEqual([]);
        await press("discoverConfirm");
        await shows(share.checking);
        await shows(share.meanwhile);
        expect(orbit.sent("discover")).toEqual([{ viewer: asked("sara"), on: true }]);
        await vi.waitFor(() =>
            expect(game.shared).toHaveBeenCalledWith(
                expect.objectContaining({ destination: "discover", listed: false })
            )
        );
        expect(text()).toContain(share.picture);
        expect(text()).toContain(share.cover);

        // Nobody else finds it while it is being checked
        game.token = "omar";
        const browse = document.createElement("div");
        browse.className = "list";
        document.body.appendChild(browse);
        const checking = new GalleryWindow({ target: browse, props: { visible: true } });
        views.push(checking);
        await press("Discover");
        await shows("Pixel Quiz");
        expect(titles()).not.toContain("Summer meetup");
        checking.$destroy();
        views = views.filter((view) => view !== checking);

        // The check passes: Share reads where it stands and names the shelf
        game.token = "sara";
        orbit.pass(MEETUP);
        await controller.read();
        await shows(share.listed + " · Games");
        await shows(share.public);

        // Sara keeps it out of the Games shelf (New only)
        const select = document.querySelector<HTMLSelectElement>('[data-testid="discoverShare"] select');
        if (!select) throw new Error("No shelf choice");
        expect(select.value).toBe("auto");
        select.value = "none";
        select.dispatchEvent(new Event("change"));
        await vi.waitFor(() => expect(orbit.sent("discover").at(-1)).toEqual({ viewer: asked("sara"), shelf: "none" }));

        game.token = "omar";
        const listed = new GalleryWindow({ target: browse, props: { visible: true } });
        views.push(listed);
        await press("Discover");
        await shows("Summer meetup");
        await press("Games");
        await vi.waitFor(() => expect(titles()).toEqual(["Pixel Quiz"]));
        listed.$destroy();
        views = views.filter((view) => view !== listed);

        // Sara takes it off Discover; her link is untouched and Omar no longer finds it
        game.token = "sara";
        sheet.askToRemove();
        await shows(share.removeQuestion);
        await press("discoverConfirm");
        await vi.waitFor(() => expect(orbit.sent("discover").at(-1)).toEqual({ viewer: asked("sara"), on: false }));
        await gone(share.checking);
        await vi.waitFor(() =>
            expect(document.querySelector('[data-testid="discoverChoice"]')?.getAttribute("aria-checked")).toBe("false")
        );
        expect(game.shared).toHaveBeenCalledOnce();

        game.token = "omar";
        views.push(new GalleryWindow({ target: browse, props: { visible: true } }));
        await press("Discover");
        await shows("Pixel Quiz");
        expect(titles()).not.toContain("Summer meetup");
    });
});
