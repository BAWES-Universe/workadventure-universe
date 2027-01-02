import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { discoverWords } from "../../../i18n/discover";
import { browseRoutes } from "../../../common/Discover";
import type { DiscoverCard } from "./api";
import { counted } from "./count";
import { starChanged } from "./model";
import Discover from "./Discover.svelte";
import OpenBar from "./OpenBar.svelte";
import MakerStats from "./Saved/MakerStats.svelte";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://test.example/" }));
vi.mock("../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "" }));
vi.mock("../openArtifact", () => ({ openArtifactFromCard: vi.fn() }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: {
        isLogged: () => true,
        getLocalUser: () => ({ uuid: "member" }),
        getAuthToken: () => "member",
    },
}));
vi.mock("../../../i18n/i18n-svelte", async () => {
    const { writable } = await import("svelte/store");
    const locale = writable("en-US");
    return { locale, setLocale: locale.set };
});

const words = discoverWords("en-US");
const card = (id: string, over: Partial<DiscoverCard> = {}): DiscoverCard => ({
    subjectId: id,
    kind: "artifact",
    version: 3,
    listingId: "listing-" + id,
    title: "Title " + id,
    listedAt: "2026-12-16T13:00:00.000Z",
    shelfId: "games",
    artifactKind: "app",
    makerName: "Sara",
    makerHandle: "sara",
    brickName: "Scout",
    starred: false,
    isNew: false,
    own: false,
    starCounted: false,
    ...over,
});
const shelves = [
    { id: "new", slug: "new", label: { en: "New", ar: "الجديد" }, artifactsOnly: false },
    { id: "games", slug: "games", label: { en: "Games", ar: "ألعاب" }, artifactsOnly: true },
];
let answers: Record<string, (body: Record<string, unknown>) => unknown>;
let target: HTMLElement;
let view: { $destroy(): void } | undefined;
const all = (selector: string) => target.querySelectorAll<HTMLButtonElement>(selector);
function one(selector: string) {
    const node = target.querySelector<HTMLButtonElement>(selector);
    if (!node) throw new Error("Missing " + selector);
    return node;
}
const sent = (route: string) => post.mock.calls.filter((call) => call[0] === route).map((call) => call[1]);
const until = (check: () => void) => vi.waitFor(check, { interval: 5 });

beforeEach(() => {
    sessionStorage.clear();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const action = url.split("/artifacts/")[1];
        const reply = await post(action, JSON.parse(init.body as string));
        return { ok: true, json: () => Promise.resolve(reply) };
    });
    target = document.createElement("div");
    target.className = "list";
    document.body.appendChild(target);
    answers = {
        "discover/shelves": () => ({ shelves }),
        "discover/page": ({ shelf, format }) => ({
            items: shelf === "picks" ? [] : [card(format === "brick_template" ? "made" : "newest", { isNew: true })],
            next: null,
        }),
        "discover/rows": () => ({ trending: [card("rising", { stars: 23, opened: 140 })], fresh: [], popular: [] }),
        "discover/ranked": ({ offset }) => ({ items: [card(offset ? "second" : "ranked")], next: offset ? null : 24 }),
        "discover/detail": () => ({
            item: card("open", { stars: 7, opened: 140 }),
            collections: [],
            place: { rank: 3, shelfId: "games", label: { en: "Games", ar: "ألعاب" } },
        }),
        "discover/star": ({ starred, public: count }) => ({
            starred,
            starCounted: !!starred && !!count,
            stars: starred && count ? 8 : 7,
        }),
    };
    post.mockImplementation((route: string, body: Record<string, unknown>) => {
        const answer = answers[route];
        if (!answer) throw new Error("Not there");
        return answer(body);
    });
});
afterEach(() => {
    view?.$destroy();
    view = undefined;
    target.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("Stars and popular rows", () => {
    it("draws the rows that have something, with numbers as icons and words for readers", async () => {
        view = new Discover({ target, props: { visible: true } });
        await until(() => expect(target.textContent).toContain(words.trending));
        expect(all('[data-testid="discoverRow-trending"]')).toHaveLength(1);
        expect(all('[data-testid="discoverRow-popular"]')).toHaveLength(0);
        expect(all('[aria-label="23 stars"]')).toHaveLength(1);
        expect(all('[aria-label="140 people opened it"]')).toHaveLength(1);
        // Too new for numbers: it says New instead, never a zero
        await until(() => expect(all('[data-testid="discoverNew"]').length).toBeGreaterThan(0));
        // No Picks: the newest templates stand in their place
        await until(() => expect(target.textContent).toContain("Title made"));
        expect(sent("discover/rows")[0]).toEqual({ language: "en" });

        one('[data-testid="discoverRowAll-trending"]').click();
        await until(() => expect(target.textContent).toContain("Title ranked"));
        expect(sent("discover/ranked").at(-1)).toEqual({ sort: "trending", shelf: "new", language: "en" });
    });

    it("orders a category by popularity, goes further down it, and keeps newest first one tap away", async () => {
        view = new Discover({ target, props: { visible: true } });
        await until(() => expect(all('[data-testid="discoverShelf"]').length).toBeGreaterThan(1));
        all('[data-testid="discoverShelf"]')[1].click();
        await until(() => expect(target.textContent).toContain("Title ranked"));
        expect(one('[data-testid="discoverOrder-popular"]').getAttribute("aria-pressed")).toBe("true");

        one(".more").click();
        await until(() => expect(target.textContent).toContain("Title second"));
        expect(sent("discover/ranked").at(-1)).toMatchObject({ offset: 24, shelf: "games" });

        one('[data-testid="discoverOrder-new"]').click();
        await until(() => expect(sent("discover/page").at(-1)).toMatchObject({ shelf: "games" }));
        await until(() => expect(one('[data-testid="discoverOrder-new"]').getAttribute("aria-pressed")).toBe("true"));
    });

    it("looks as before with an Orbit that ranks and counts nothing", async () => {
        delete answers["discover/rows"];
        delete answers["discover/ranked"];
        view = new Discover({ target, props: { visible: true } });
        await until(() => expect(all('[data-testid="discoverShelf"]').length).toBeGreaterThan(1));
        all('[data-testid="discoverShelf"]')[1].click();
        await until(() => expect(sent("discover/page").at(-1)).toMatchObject({ shelf: "games" }));
        await until(() => expect(target.textContent).toContain("Title newest"));
        expect(all('[data-testid^="discoverOrder-"]')).toHaveLength(0);
        expect(all('[data-testid^="discoverRow-"]')).toHaveLength(0);
    });

    it("stars an open creation in one tap, says who sees what, and takes it back", async () => {
        view = new OpenBar({ target, props: { id: "open", version: 3 } });
        await until(() => expect(target.textContent).toContain("#3 in Games this week"));
        one('[data-testid="discoverOpenStar"]').click();
        await until(() => expect(target.textContent).toContain(words.publicStar));
        expect(sent("discover/star").at(-1)).toEqual({
            kind: "artifact",
            subjectId: "open",
            starred: true,
            public: true,
        });
        expect(one('[data-testid="discoverOpenStar"]').textContent).toContain("8");

        one('[data-testid="discoverPublicNote"] button').click();
        await until(() => expect(target.textContent).not.toContain(words.publicStar));
        expect(sent("discover/star").at(-1)).toMatchObject({ starred: false, public: false });
    });

    it("drops the bar's failure once the star goes through somewhere else", async () => {
        answers["discover/star"] = () => ({ starred: false });
        view = new OpenBar({ target, props: { id: "open", version: 3 } });
        await until(() => expect(all('[data-testid="discoverOpenStar"]')).toHaveLength(1));
        one('[data-testid="discoverOpenStar"]').click();
        await until(() => expect(all('[role="alert"]')).toHaveLength(1));
        starChanged("artifact", "open", { starred: true, starCounted: true, stars: 8 });
        await until(() => expect(all('[role="alert"]')).toHaveLength(0));
        expect(one('[data-testid="discoverOpenStar"]').getAttribute("aria-pressed")).toBe("true");
    });

    it("shows a private star from before as not given, and Undo leaves it private again", async () => {
        answers["discover/detail"] = () => ({
            item: card("open", { starred: true, starCounted: false }),
            collections: [],
        });
        view = new OpenBar({ target, props: { id: "open", version: 3 } });
        await until(() => expect(all('[data-testid="discoverOpenStar"]')).toHaveLength(1));
        expect(one('[data-testid="discoverOpenStar"]').getAttribute("aria-pressed")).toBe("false");
        one('[data-testid="discoverOpenStar"]').click();
        await until(() => expect(all('[data-testid="discoverPublicNote"]')).toHaveLength(1));
        one('[data-testid="discoverPublicNote"] button').click();
        await until(() => expect(sent("discover/star")).toHaveLength(2));
        expect(sent("discover/star")[1]).toMatchObject({ starred: true, public: false });
    });

    it.each([
        ["an older Orbit", { starCounted: undefined }],
        ["their own work", { own: true }],
        ["another version", { version: 4 }],
    ])("has no bar for %s", async (_name, over) => {
        answers["discover/detail"] = () => ({ item: card("open", over), collections: [] });
        view = new OpenBar({ target, props: { id: "open", version: 3 } });
        await until(() => expect(sent("discover/detail")).toHaveLength(1));
        await tick();
        expect(all('[data-testid="discoverOpenBar"]')).toHaveLength(0);
    });

    it("shows a maker their numbers, and nothing that would pick a person out", async () => {
        answers["discover/stats"] = () => ({
            items: [
                {
                    card: card("mine", { own: true }),
                    nobody: false,
                    stars: 23,
                    opened: 140,
                    weeks: [{ start: "2026-12-24T00:00:00.000Z", people: 40 }],
                    usual: 26,
                    better: true,
                    ahead: { tenths: 8, label: { en: "Games", ar: "ألعاب" } },
                },
                { card: card("unseen", { own: true }), nobody: true, fresh: true },
            ],
        });
        view = new MakerStats({ target });
        await until(() => expect(all('[data-testid="makerStatsRow"]')).toHaveLength(2));
        expect(target.textContent).toContain(words.nobody);
        all('[data-testid="makerStatsRow"]')[0].click();
        await tick();
        const sheet = one("dialog").textContent ?? "";
        expect(sheet).toContain("people opened it this week");
        expect(sheet).toContain("Your usual week: 26 people");
        expect(sheet).toContain("Ahead of 8 in 10 in Games");
        // Copies under five are never sent, so they are never shown as a number
        expect(sheet).toContain(words.underFive);
    });

    it("says since when it counts, not that fewer than 5 opened work from before", async () => {
        answers["discover/stats"] = () => ({
            items: [
                {
                    card: card("older", { own: true }),
                    nobody: false,
                    since: "2026-12-31T12:00:00.000Z",
                    weeks: [{ start: "2026-12-31T12:00:00.000Z" }],
                },
            ],
        });
        view = new MakerStats({ target });
        await until(() => expect(all('[data-testid="makerStatsRow"]')).toHaveLength(1));
        const since = words.countingSince.replace("{day}", "Dec 31");
        expect(one('[data-testid="makerStatsRow"]').textContent).toContain(since);
        one('[data-testid="makerStatsRow"]').click();
        await tick();
        expect(one('[data-testid="makerStatsFewWeek"]').textContent).toContain(since);
        expect(target.textContent).not.toContain(words.fewPeople);
        expect(target.textContent).not.toContain(words.fewWeek);
    });

    it("draws nothing for a maker with an older Orbit", async () => {
        view = new MakerStats({ target });
        await until(() => expect(sent("discover/stats")).toHaveLength(1));
        await tick();
        expect(all('[data-testid="makerStats"]')).toHaveLength(0);
    });

    it("keeps the numbers through the game server, and only a member asks for their own", () => {
        const answer = browseRoutes.page.answer.parse({ items: [card("a", { stars: 6, made: 9 })], next: null });
        expect(answer.items[0]).toMatchObject({ stars: 6, made: 9, starCounted: false });
        expect(browseRoutes.stats.guest).toBe(false);
        expect(browseRoutes.stats.body.safeParse({ userId: "someone" }).success).toBe(false);
    });

    it("says Arabic numbers in their own forms", () => {
        const forms = discoverWords("ar-SA").starsCount;
        expect(counted(forms, 5, "ar-SA")).toContain("نجوم");
        expect(counted(forms, 23, "ar-SA")).toContain("نجمة");
    });
});
