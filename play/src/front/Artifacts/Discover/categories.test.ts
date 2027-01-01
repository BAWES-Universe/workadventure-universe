import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import { discoverWords } from "../../../i18n/discover";
import { memberRoutes } from "../../../common/Discover";
import type { DiscoverCard, DiscoverStatus, Shelf } from "./api";
import { chipsOf, likeOf, placeOf } from "./categories";
import { destination } from "./open";
import { discoverShare } from "./shareState";
import Discover from "./Discover.svelte";
import FindMore from "./FindMore.svelte";
import Place from "./Place.svelte";

const { post, showWindow } = vi.hoisted(() => ({ post: vi.fn(), showWindow: vi.fn() }));
vi.mock("../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://test.example/" }));
vi.mock("../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "" }));
vi.mock("../openYourArtifacts", () => ({ openYourArtifacts: showWindow, openArtifactsWindow: showWindow }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: { isLogged: () => true, getLocalUser: () => ({ uuid: "me" }), getAuthToken: () => "member" },
}));
vi.mock("../../../i18n/i18n-svelte", async () => {
    const { writable } = await import("svelte/store");
    const locale = writable("en-US");
    return { locale, setLocale: locale.set };
});
vi.mock("../chatArtifactsList", async () => {
    const { writable } = await import("svelte/store");
    return { yourArtifactsList: () => writable({ artifacts: [] }) };
});
vi.mock("../DailyPublishing/api", () => ({ loadPersonal: vi.fn().mockRejectedValue(new Error("offline")) }));
vi.mock("./Showcase/state", async () => {
    const { writable } = await import("svelte/store");
    return { roomShowcase: writable(undefined), loadRoomShowcase: vi.fn(), keepShowcase: vi.fn() };
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const shelf = (id: string, slug: string, en: string, used?: boolean, tags?: string[]): Shelf => ({
    id,
    slug,
    label: { en, ar: en + " ar" },
    artifactsOnly: false,
    ...(used === undefined ? {} : { used, tags: tags ?? [] }),
});
const GAMES = uuid(1);
const LEARNING = uuid(2);
const TOOLS = uuid(3);
const MONEY = uuid(4);
const fresh = [
    shelf("new", "new", "New", true),
    shelf(GAMES, "games", "Games", true, ["puzzle", "arcade"]),
    shelf(LEARNING, "learning", "Learning", true, ["kids"]),
    shelf(TOOLS, "tools", "Tools", true),
    shelf(MONEY, "money", "Money", false),
];
const older = [shelf("new", "new", "New"), shelf(GAMES, "games", "Games"), shelf(MONEY, "money", "Money")];
const groups = [{ slug: "play", label: { en: "Play", ar: "اللعب" } }];
const tags = ["puzzle", "arcade", "kids", "action", "board", "card", "casual"].map((slug) => ({
    slug,
    group: "play",
    label: { en: slug[0].toUpperCase() + slug.slice(1), ar: slug + " ar" },
}));
const maze: DiscoverCard = {
    subjectId: "maze",
    kind: "artifact",
    version: 1,
    listingId: "listing-1",
    title: "Moon Maze",
    listedAt: "2026-12-30T10:00:00.000Z",
    shelfId: GAMES,
    secondShelfId: LEARNING,
    tags: ["puzzle", "arcade", "kids"],
    artifactKind: "app",
    makerName: "Sara",
    brickName: "Scout",
    makerHandle: "sara",
    starred: false,
};
const words = discoverWords("en-US");

let catalog: { shelves: Shelf[]; tags?: typeof tags; groups?: typeof groups };
let list: HTMLElement;
let view: { $destroy(): void } | undefined;
const all = <T extends HTMLElement = HTMLButtonElement>(selector: string) =>
    Array.from(list.querySelectorAll<T>(selector));
function find<T extends HTMLElement = HTMLButtonElement>(selector: string): T {
    const node = list.querySelector<T>(selector);
    if (!node) throw new Error("Missing " + selector);
    return node;
}
const texts = (selector: string) => all(selector).map((node) => node.textContent?.trim());
const there = async (selector: string) => vi.waitFor(() => find(selector), { interval: 5 });
async function click(selector: string) {
    find(selector).click();
    await tick();
}
const pages = () => post.mock.calls.filter(([route]) => route === "discover/page").map(([, body]) => body);

beforeEach(async () => {
    sessionStorage.clear();
    catalog = { shelves: fresh, tags, groups };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (typeof init.body !== "string") throw new Error("Expected JSON");
        const reply = await post(url.split("/artifacts/")[1], JSON.parse(init.body));
        return { ok: true, json: () => Promise.resolve(reply) };
    });
    const { setLocale } = await import("../../../i18n/i18n-svelte");
    setLocale("en-US");
    list = document.createElement("div");
    list.className = "list";
    document.body.appendChild(list);
    post.mockImplementation((route) => {
        if (route === "discover/shelves") return catalog;
        if (route === "discover/page") return { items: [{ ...maze }], next: null };
        if (route === "discover/starred") return { items: [], next: null };
        throw new Error("Optional integration unavailable");
    });
});
afterEach(() => {
    view?.$destroy();
    view = undefined;
    destination.set(undefined);
    list.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("categories in Discover", () => {
    const mount = () => (view = new Discover({ target: list, props: { visible: true } }));
    const chips = () => texts('[data-testid="discoverShelf"]');

    it("leaves empty categories out of the chips and the list, and moves the chosen one after All", async () => {
        mount();
        await there('[data-testid="discoverCategories"]');
        expect(chips()).toEqual([words.all, "Games", "Learning", "Tools"]);
        await click('[data-testid="discoverCategories"]');
        expect(texts(".categories button")).toEqual(["Games", "Learning", "Tools"]);
        await click('[data-testid="category-learning"]');
        expect(list.querySelector("dialog")).toBeNull();
        expect(chips()).toEqual([words.all, "Learning", "Games", "Tools"]);
        expect(find('[data-testid="discoverShelf"][aria-pressed="true"]').textContent).toBe("Learning");
        await vi.waitFor(() => expect(document.activeElement).toBe(find('[data-testid="discoverCategories"]')));
        await vi.waitFor(() => expect(pages().at(-1)).toEqual({ shelf: LEARNING }));
    });

    it("filters by one tag at a time and clears it on a second tap, under the Games title", async () => {
        mount();
        await there('[data-testid="discoverShelf"]');
        expect(list.querySelector('[data-testid="discoverTag"]')).toBeNull();
        await click('[data-testid="discoverShelf"]:nth-of-type(3)');
        await there('[data-testid="discoverTag"]');
        expect(texts("h3")).toContain("Games");
        expect(texts('[data-testid="discoverTag"]')).toEqual(["Puzzle", "Arcade"]);
        await click('[data-tag="arcade"]');
        expect(texts('[data-testid="discoverTag"]')).toEqual(["Arcade", "Puzzle"]);
        expect(find('[data-tag="arcade"]').getAttribute("aria-pressed")).toBe("true");
        await vi.waitFor(() => expect(pages().at(-1)).toEqual({ shelf: GAMES, tag: "arcade" }));
        await click('[data-tag="puzzle"]');
        expect(all('[data-testid="discoverTag"][aria-pressed="true"]')).toHaveLength(1);
        await vi.waitFor(() => expect(pages().at(-1)).toEqual({ shelf: GAMES, tag: "puzzle" }));
        await click('[data-tag="puzzle"]');
        expect(all('[data-testid="discoverTag"][aria-pressed="true"]')).toHaveLength(0);
        await vi.waitFor(() => expect(pages().at(-1)).toEqual({ shelf: GAMES }));
    });

    it("looks as before on an Orbit that says nothing about what is in use", async () => {
        catalog = { shelves: older };
        mount();
        await there('[data-testid="discoverShelf"]');
        expect(chips()).toEqual([words.all, "Games", "Money"]);
        expect(list.querySelector('[data-testid="discoverCategories"]')).toBeNull();
        await click('[data-testid="discoverShelf"]:nth-of-type(2)');
        await vi.waitFor(() => expect(pages().at(-1)).toEqual({ shelf: GAMES }));
        await vi.waitFor(() => expect(list.textContent).toContain(maze.title));
        expect(list.querySelector('[data-testid="discoverTag"]')).toBeNull();
        expect(texts("h3")).not.toContain("Games");
        expect(chips()).toEqual([words.all, "Games", "Money"]);
    });

    it("opens on the category and tag it was sent to", async () => {
        view = new Discover({
            target: list,
            props: { visible: true, focus: { shelf: LEARNING, tag: "kids" } },
        });
        await there('[data-testid="discoverTag"]');
        expect(pages()).toEqual([{ shelf: LEARNING, tag: "kids" }]);
        expect(chips()[1]).toBe("Learning");
        expect(find('[data-tag="kids"]').getAttribute("aria-pressed")).toBe("true");
    });
});

describe("Find more like this", () => {
    it("shows both categories and the tags, and opens Discover on the one tapped", async () => {
        view = new FindMore({ target: list, props: { card: maze } });
        await there(".find");
        expect(texts("button")).toEqual(["Games", "Learning", "Puzzle", "Arcade", "Kids"]);
        all("button")[1].click();
        await vi.waitFor(() => expect(get(destination)).toEqual({ shelf: LEARNING, tag: undefined }));
        all("button")[3].click();
        await vi.waitFor(() => expect(get(destination)).toEqual({ shelf: GAMES, tag: "arcade" }));
    });

    it.each([
        ["has neither", { shelfId: null, secondShelfId: null, tags: [] }, fresh],
        ["is on an older Orbit", { secondShelfId: undefined, tags: undefined }, older],
    ])("has no block when a creation %s", async (_, change, shelves) => {
        catalog = { shelves, tags, groups };
        view = new FindMore({ target: list, props: { card: { ...maze, ...change } } });
        await vi.waitFor(() => expect(post).toHaveBeenCalled());
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(list.querySelector(".find")).toBeNull();
    });
});

const status: DiscoverStatus = {
    itemId: "item",
    on: true,
    state: "on_discover",
    version: 1,
    reason: null,
    shelf: { chosen: GAMES, source: "auto", maker: { state: "unanswered", shelfId: null }, auto: GAMES, lock: null },
    second: { chosen: LEARNING, source: "auto", maker: { state: "unanswered", shelfId: null }, auto: LEARNING },
    tags: { chosen: ["puzzle", "arcade", "kids"], source: "auto" },
};

describe("the maker's categories and tags", () => {
    let current: DiscoverStatus;
    let saved: ReturnType<typeof vi.fn>;
    async function mount() {
        saved = vi.fn().mockImplementation((_, change) => {
            const pick = (value: string | undefined, before: string | null) =>
                value === undefined ? before : value === "none" ? null : value;
            current = {
                ...current,
                shelf: {
                    ...current.shelf,
                    maker: { state: "shelf", shelfId: pick(change.shelf, placeOf(current).main) },
                },
                second: {
                    ...current.second!,
                    maker: {
                        state: change.second === "none" ? "none" : "shelf",
                        shelfId: pick(change.second, placeOf(current).second),
                    },
                },
                tags: change.tags ? { chosen: change.tags, source: "maker" } : current.tags,
            };
            return Promise.resolve({ discover: current });
        });
        const controller = discoverShare(
            "maze",
            () =>
                Promise.resolve({
                    getDiscoverStatus: () => Promise.resolve({ discover: current }),
                    getShelves: () => Promise.resolve(fresh),
                    setDiscover: saved,
                    requestReview: () => Promise.reject(new Error("unused")),
                }),
            () => Promise.resolve()
        );
        controller.connect(true, { kind: "published", version: 1, at: "2026-12-30T10:00:00.000Z" } as never, "en-US");
        view = new Place({ target: list, props: { controller } });
        await there('[data-testid="place-tag-kids"]');
    }
    const row = (slot: string) => find(`[data-testid="place-${slot}"] strong`).textContent;
    beforeEach(() => (current = structuredClone(status)));

    it("lists all categories, and leaves the main one out of the second with its own None", async () => {
        await mount();
        expect(row("main")).toBe("Games");
        expect(row("second")).toBe("Learning");
        expect(list.textContent).toContain(words.pickedForYou);
        await click('[data-testid="place-main"]');
        expect(texts(".categories button")).toEqual(["Games", "Learning", "Tools", "Money"]);
        await click("[data-back]");
        await click('[data-testid="place-second"]');
        expect(texts(".categories button")).toEqual(["Learning", "Tools", "Money"]);
        await click('[data-testid="place-no-second"]');
        expect(saved).toHaveBeenLastCalledWith("maze", { second: "none" });
        await vi.waitFor(() => expect(row("second")).toBe(words.none));
    });

    it("swaps the two when the second is picked as the main one, in one save", async () => {
        await mount();
        await click('[data-testid="place-main"]');
        await click('[data-testid="category-learning"]');
        expect(saved).toHaveBeenCalledOnce();
        expect(saved).toHaveBeenLastCalledWith("maze", { shelf: LEARNING, second: GAMES });
        await vi.waitFor(() => expect(row("main")).toBe("Learning"));
        expect(row("second")).toBe("Games");
    });

    it("has no second row to open without a main one, and clears a saved second picked as main", async () => {
        current.shelf = { ...current.shelf, chosen: null, auto: null };
        current.second = {
            chosen: null,
            source: "maker",
            maker: { state: "shelf", shelfId: LEARNING },
            auto: null,
        };
        await mount();
        expect(row("second")).toBe(words.none);
        expect(find('[data-testid="place-second"]').disabled).toBe(true);
        await click('[data-testid="place-main"]');
        await click('[data-testid="category-learning"]');
        expect(saved).toHaveBeenLastCalledWith("maze", { shelf: LEARNING, second: "none" });
    });

    it("takes a tag off with its ×, and greys the rest at five", async () => {
        await mount();
        await click('[data-testid="place-tag-arcade"]');
        expect(saved).toHaveBeenLastCalledWith("maze", { tags: ["puzzle", "kids"] });
        await vi.waitFor(() => expect(list.querySelector('[data-testid="place-tag-arcade"]')).toBeNull());
        await click('[data-testid="place-add"]');
        for (const slug of ["action", "board", "card"]) {
            // eslint-disable-next-line no-await-in-loop -- One tap after another.
            await click(`[data-testid="tag-${slug}"]`);
        }
        expect(find(".count").textContent).toBe("5 of 5");
        expect(find('[data-testid="tag-casual"]').disabled).toBe(true);
        expect(find('[data-testid="tag-board"]').disabled).toBe(false);
        await click('[data-testid="tag-casual"]');
        await click('[data-testid="place-done"]');
        expect(saved).toHaveBeenLastCalledWith("maze", { tags: ["puzzle", "kids", "action", "board", "card"] });
        expect(memberRoutes.discover.body.safeParse({ tags: saved.mock.lastCall?.[1].tags }).success).toBe(true);
        expect(memberRoutes.discover.body.safeParse({ tags: ["a", "b", "c", "d", "e", "f"] }).success).toBe(false);
    });

    it("saves nothing when the tags are left as they were", async () => {
        await mount();
        await click('[data-testid="place-add"]');
        await click("[data-back]");
        expect(saved).not.toHaveBeenCalled();
    });
});

describe("what the screens work from", () => {
    it("shows the maker's own pick over the check's, and never the same category twice", () => {
        const picked = structuredClone(status);
        picked.shelf.maker = { state: "shelf", shelfId: LEARNING };
        expect(placeOf(picked)).toEqual({ main: LEARNING, second: null, tags: ["puzzle", "arcade", "kids"] });
    });

    it("keeps the chips and the block as they were without categories", () => {
        expect(chipsOf(older, GAMES)).toEqual(older);
        expect(likeOf(maze, older, tags)).toEqual({ categories: [], tags: [] });
    });
});
