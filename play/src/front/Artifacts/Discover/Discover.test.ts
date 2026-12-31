import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { discoverWords } from "../../../i18n/discover";
import arabic from "../../../i18n/ar-SA/chat";
import { GUEST_BRICK_ID } from "../../Chat/Bricks/GuestBrick";
import { REPORT_MAX } from "../../../common/Discover";
import { type DiscoverCard, getStarred } from "./api";
import { destination, inDiscover, openDiscover, yoursAsked } from "./open";
import Discover from "./Discover.svelte";
import OpenActions from "./OpenActions.svelte";
import GalleryWindow from "./GalleryWindow.svelte";

const { post, session, open, showTemplate, signIn, showWindow, openBrickChat, bricks } = vi.hoisted(() => ({
    openBrickChat: vi.fn(),
    bricks: [
        { id: "off", name: "Lina", enabled: false, isDefault: false },
        { id: "first", name: "Sami", enabled: true, isDefault: false },
        { id: "mine", name: "Brick", enabled: true, isDefault: true },
    ],
    post: vi.fn(),
    session: { token: "member" },
    open: vi.fn(),
    showTemplate: vi.fn(),
    signIn: vi.fn(),
    showWindow: vi.fn(),
}));
vi.mock("../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://test.example/" }));
vi.mock("../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "" }));
vi.mock("../openArtifact", () => ({ openArtifactFromCard: open }));
vi.mock("../../Chat/Bricks/BrickChat", () => ({ openBrickChat }));
vi.mock("../../Chat/Bricks/MyBricksStore", async () => {
    const { writable } = await import("svelte/store");
    return { myBricksStore: writable(bricks), loadMyBricks: vi.fn() };
});
vi.mock("../openYourArtifacts", () => ({ openYourArtifacts: showWindow, openArtifactsWindow: showWindow }));
vi.mock("../../Chat/Bricks/Templates/OpenTemplates", () => ({ openTemplateSheet: showTemplate }));
vi.mock("../../Connection/ConnectionManager", () => ({ connectionManager: { goToSignIn: signIn } }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: {
        isLogged: () => session.token === "member",
        getLocalUser: () => ({ uuid: session.token }),
        getAuthToken: () => session.token,
    },
}));
vi.mock("../../../i18n/i18n-svelte", () => {
    const locale = writable("en-US");
    return { locale, setLocale: locale.set };
});
vi.mock("../chatArtifactsList", () => ({ yourArtifactsList: () => writable({ artifacts: [] }) }));
vi.mock("../DailyPublishing/api", () => ({ loadPersonal: vi.fn().mockRejectedValue(new Error("offline")) }));

const quiz: DiscoverCard = {
    subjectId: "quiz",
    kind: "artifact",
    version: 3,
    listingId: "listing-1",
    title: "Pixel Quiz",
    listedAt: "2026-12-16T13:00:00.000Z",
    shelfId: "games",
    artifactKind: "app",
    makerName: "Sara",
    brickName: "Scout",
    // A named maker always has a handle; a null handle is Orbit's public line for a maker without a public name
    makerHandle: "sara",
    starred: false,
};
const template: DiscoverCard = {
    ...quiz,
    kind: "brick_template",
    subjectId: "template",
    listingId: "listing-2",
    title: "Music companion",
    artifactKind: null,
    shelfId: null,
    brickName: null,
};
const cursor = { listingId: quiz.listingId, listedAt: quiz.listedAt };
const shelves = [
    { id: "new", slug: "new", label: { en: "New", ar: "الجديد" }, artifactsOnly: false },
    { id: "games", slug: "games", label: { en: "Games", ar: "ألعاب" }, artifactsOnly: true },
];
const words = discoverWords("en-US");
let list: HTMLElement;
let view: { $destroy(): void } | undefined;
let page: ReturnType<typeof vi.fn>;
let detail: ReturnType<typeof vi.fn>;
let report: ReturnType<typeof vi.fn>;
let save: ReturnType<typeof vi.fn>;
const text = () => list.textContent ?? "";
const arrived = async (line: string) => vi.waitFor(() => expect(text()).toContain(line), { interval: 5 });
const cards = () => list.querySelectorAll('[data-testid="discoverCard"]');
function find<T extends HTMLElement = HTMLButtonElement>(selector: string, index = 0): T {
    const node = list.querySelectorAll<T>(selector)[index];
    if (!node) throw new Error("Missing " + selector);
    return node;
}
async function click(name: string, index = 0) {
    find(`[data-testid="discover${name}"]`, index).click();
    await tick();
}
async function byLabel(name: string) {
    const node = Array.from(list.querySelectorAll("button")).find((button) => button.textContent?.trim() === name);
    if (!node) throw new Error("Missing " + name);
    node.click();
    await tick();
}
async function search(value: string) {
    const input = find<HTMLInputElement>('[data-testid="discoverSearch"]');
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await tick();
    find("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
}
function mount() {
    const gallery = new Discover({ target: list, props: { visible: true } });
    view = gallery;
    return gallery;
}

beforeEach(async () => {
    sessionStorage.clear();
    session.token = "member";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const action = url.split("/artifacts/")[1];
        if (typeof init.body !== "string") throw new Error("Expected JSON");
        const reply = await post(action, JSON.parse(init.body));
        return { ok: true, json: () => Promise.resolve(reply) };
    });
    const { setLocale } = await import("../../../i18n/i18n-svelte");
    setLocale("en-US");
    list = document.createElement("div");
    list.className = "list";
    document.body.appendChild(list);
    page = vi.fn().mockImplementation(({ shelf }) => ({ items: shelf === "picks" ? [] : [{ ...quiz }], next: null }));
    detail = vi.fn().mockImplementation(({ listingId }) => ({
        item: listingId === template.listingId ? { ...template } : { ...quiz },
        collections: [],
    }));
    report = vi.fn().mockResolvedValue({ reported: true });
    save = vi.fn().mockImplementation(({ starred }) => ({ starred }));
    post.mockImplementation((route, body) => {
        switch (route) {
            case "discover/shelves":
                return { shelves };
            case "discover/page":
                return page(body);
            case "discover/detail":
                return detail(body);
            case "discover/report":
                return report(body);
            case "discover/star":
                return save(body);
            case "discover/starred":
                return { items: [], next: null };
            case "discover/measure":
                throw new Error("Analytics unavailable");
            default:
                throw new Error("Optional integration unavailable");
        }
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

describe("Discover in the artifact window", () => {
    it("fills the actual slot and focuses only a currently listed item on a sharing receipt", async () => {
        session.token = "guest";
        view = new GalleryWindow({ target: list, props: { visible: true } });
        expect(cards()).toHaveLength(0);
        expect(Array.from(list.querySelectorAll("nav button"), (button) => button.textContent)).toEqual([
            "Discover",
            "Yours",
        ]);
        openDiscover("quiz");
        await arrived(quiz.title);
        expect(showWindow).toHaveBeenCalledOnce();
        expect(detail).toHaveBeenCalledWith({ kind: "artifact", subjectId: "quiz" });
        expect(page).not.toHaveBeenCalled();
        expect(find("nav button").getAttribute("aria-pressed")).toBe("true");
        const changed = vi.fn();
        const stop = inDiscover.subscribe(changed);
        expect(changed).toHaveBeenLastCalledWith(true);
        await byLabel("Yours");
        expect(changed).toHaveBeenLastCalledWith(false);
        stop();
        expect(cards()).toHaveLength(0);
    });

    it("turns to Yours when their own things are asked for, and back when Discover is", async () => {
        view = new GalleryWindow({ target: list, props: { visible: true } });
        openDiscover();
        await arrived(quiz.title);
        yoursAsked.set(true);
        await vi.waitFor(() => expect(find("nav button", 1).getAttribute("aria-pressed")).toBe("true"));
        expect(cards()).toHaveLength(0);
        // Asked for Discover in the same breath as the window: Discover wins.
        yoursAsked.set(true);
        openDiscover();
        await arrived(quiz.title);
        expect(find("nav button").getAttribute("aria-pressed")).toBe("true");
    });

    it("offers what others made from a Yours with nothing in it", async () => {
        session.token = "guest";
        view = new GalleryWindow({ target: list, props: { visible: true } });
        await vi.waitFor(() => expect(list.querySelector('[data-testid="seeOthers"]')).not.toBeNull());
        expect(find('[data-testid="seeOthers"]').textContent?.trim()).toContain(words.others);
        find('[data-testid="seeOthers"]').click();
        await arrived(quiz.title);
        expect(find("nav button").getAttribute("aria-pressed")).toBe("true");
    });

    it.each([
        ["guest", GUEST_BRICK_ID],
        ["member", "mine"],
    ])("says why a nearly empty gallery is quiet and opens a %s's Brick", async (who, brickId) => {
        session.token = who;
        openBrickChat.mockResolvedValue({ id: "room" });
        mount();
        await arrived(quiz.title);
        expect(text()).toContain(words.newHere);
        await click("Make");
        await vi.waitFor(() => expect(openBrickChat).toHaveBeenCalledWith(brickId));
    });

    it("has nothing to explain once the front page is full, or has more to read", async () => {
        const six = Array.from({ length: 6 }, (_, i) => ({ ...quiz, listingId: `l${i}`, subjectId: `s${i}` }));
        page.mockImplementation(({ shelf }) => ({ items: shelf === "picks" ? [] : six, next: null }));
        const gallery = mount();
        await arrived(quiz.title);
        expect(text()).not.toContain(words.newHere);
        gallery.$destroy();
        list.innerHTML = "";

        page.mockImplementation(({ shelf }) => ({ items: shelf === "picks" ? [] : [quiz], next: cursor }));
        mount();
        await arrived(quiz.title);
        expect(text()).not.toContain(words.newHere);
    });

    it("labels only new listings since the previous visit and leaves the full New shelf available", async () => {
        const yesterday = Date.now() - 86400000;
        sessionStorage.setItem("discover:lastVisit:member", String(yesterday));
        page.mockImplementation(({ shelf }) => ({
            items:
                shelf === "picks"
                    ? []
                    : [
                          { ...quiz, listedAt: new Date(yesterday + 5000).toISOString() },
                          { ...template, listedAt: new Date(yesterday).toISOString() },
                      ],
            next: null,
        }));
        mount();
        await arrived(quiz.title);
        expect(text()).toContain("New since");
        expect(text()).not.toContain(template.title);
        await click("AllNew");
        await arrived(template.title);
        expect(text()).not.toContain("New since");
    });

    it("starts with real Picks, All first in the shelf row, then searches by kind using the server", async () => {
        page.mockImplementation(({ shelf, format }) => ({
            items: [{ ...(shelf === "picks" || format === "brick_template" ? template : quiz) }],
            next: null,
        }));
        mount();
        await arrived(quiz.title);
        expect(text().indexOf(words.picks)).toBeLessThan(text().indexOf(quiz.title));
        expect(text()).toContain(words.pickedBy);
        expect(find('[data-testid="discoverCard"]').textContent).toContain(template.title);
        expect(page).toHaveBeenCalledWith(expect.objectContaining({ shelf: "picks" }));
        expect(find('[data-testid="discoverShelf"]').textContent).toBe(words.all);
        expect(text()).toContain("Sara");
        expect(text()).toContain("Scout");
        await click("Shelf", 1);
        await arrived(quiz.title);
        expect(page).toHaveBeenLastCalledWith(expect.objectContaining({ shelf: "games" }));
        expect(text()).not.toContain(template.title);
        await search(" quiz ");
        await arrived(quiz.title);
        await byLabel(words.templates);
        await arrived(template.title);
        expect(page).toHaveBeenLastCalledWith(
            expect.objectContaining({ shelf: "new", search: "quiz", format: "brick_template" })
        );
        expect(text()).toContain(words.make);
        await click("Open");
        await vi.waitFor(() =>
            expect(showTemplate).toHaveBeenCalledWith("template", { version: template.version, guest: undefined })
        );
        expect(open).not.toHaveBeenCalled();
    });

    it.each(["en-US", "ar-SA"] as const)(
        "sees all game templates from the Games shelf itself, not from a word search (%s)",
        async (language) => {
            const { setLocale } = await import("../../../i18n/i18n-svelte");
            setLocale(language);
            const said = discoverWords(language);
            const name = shelves[1].label[language === "ar-SA" ? "ar" : "en"];
            const onGames = { ...template, title: "Snake maker", shelfId: "games" };
            const elsewhere = { ...template, subjectId: "other", listingId: "listing-3", title: `Quiet ${name} night` };
            page.mockImplementation(({ shelf, search, format }) => ({
                items:
                    shelf === "picks"
                        ? []
                        : search
                        ? [onGames, elsewhere]
                        : shelf === "games" && format === "brick_template"
                        ? [onGames]
                        : [{ ...quiz }],
                next: null,
            }));
            mount();
            await arrived(quiz.title);
            await click("Shelf", 1);
            await arrived(quiz.title);
            find(".games").click();
            await arrived(onGames.title);
            expect(page).toHaveBeenLastCalledWith({ shelf: "games", format: "brick_template" });
            expect(text()).not.toContain(elsewhere.title);
            expect(text()).toContain(said.gameTemplates);
            // The shelf stays picked, and its chip leads back to everything on it
            expect(find('[data-testid="discoverShelf"]', 1).getAttribute("aria-pressed")).toBe("true");
            expect(list.querySelector(".games")).toBeNull();
            await click("Shelf", 1);
            await arrived(quiz.title);
            expect(text()).not.toContain(onGames.title);
        }
    );

    it("replays keyset pages and restores the exact scroll position when returning from an open page", async () => {
        page.mockImplementation(({ shelf, after }) =>
            shelf === "picks"
                ? { items: [], next: null }
                : after
                ? { items: [quiz, template], next: null }
                : { items: [quiz], next: cursor }
        );
        const gallery = mount();
        await arrived(quiz.title);
        await click("AllNew");
        await arrived(quiz.title);
        await byLabel(words.more);
        await arrived(template.title);
        expect(cards()).toHaveLength(2);
        expect(page).toHaveBeenLastCalledWith(expect.objectContaining({ after: cursor }));
        list.scrollTop = 237;
        await click("Open");
        await vi.waitFor(() =>
            expect(open).toHaveBeenCalledWith(
                { id: "quiz", title: quiz.title, kind: "app", version: 3, maker: "Scout" },
                undefined
            )
        );
        gallery.$set({ visible: false });
        await tick();
        list.scrollTop = 0;
        page.mockClear();
        gallery.$set({ visible: true });
        await vi.waitFor(() => expect(list.scrollTop).toBe(237));
        expect(page).toHaveBeenLastCalledWith(expect.objectContaining({ after: cursor }));
        expect(cards()).toHaveLength(2);
    });

    it("never lets an older request replace the selected shelf, even when the response is late", async () => {
        let resolve!: (result: unknown) => void;
        page.mockImplementation(({ search }) =>
            search === "old"
                ? new Promise((done) => {
                      resolve = done;
                  })
                : { items: search ? [template] : [], next: null }
        );
        mount();
        await arrived(words.newHere);
        await search("old");
        await vi.waitFor(() => expect(resolve).toBeDefined());
        await search("new");
        await arrived(template.title);
        resolve({ items: [quiz], next: null });
        await new Promise((done) => {
            setTimeout(done, 0);
        });
        expect(text()).not.toContain(quiz.title);
        expect(cards()).toHaveLength(1);
    });

    it("separates a quiet gallery, no search matches and a recoverable outage", async () => {
        page.mockRejectedValue(new Error("unavailable"));
        mount();
        await arrived(words.offline);
        expect(text()).not.toContain(words.newHere);
        page.mockResolvedValue({ items: [], next: null });
        await byLabel(words.retry);
        await arrived(words.newHere);
        await search("empty");
        await arrived(words.noResults);
        expect(text()).not.toContain(words.newHere);
    });

    it("a guest can read and open but must sign in to star or report", async () => {
        session.token = "guest";
        mount();
        await arrived(quiz.title);
        await click("Menu");
        await click("Star");
        expect(text()).toContain(words.signIn);
        await click("SignIn");
        await vi.waitFor(() => expect(signIn).toHaveBeenCalledOnce());
        await click("Menu");
        await click("Report");
        expect(list.querySelector("dialog")).toBeNull();
        expect(save).not.toHaveBeenCalled();
        expect(report).not.toHaveBeenCalled();
        await click("Open");
        await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    });

    it("shows a guest the template and leaves signing in to Create", async () => {
        session.token = "guest";
        page.mockReturnValue({ items: [{ ...template, makerName: "Sara", makerHandle: null }] });
        detail.mockResolvedValue({ item: { ...template, makerName: "Sara", makerHandle: null } });
        mount();
        await arrived(template.title);
        await click("Open");
        await vi.waitFor(() => expect(showTemplate).toHaveBeenCalledOnce());
        expect(showTemplate).toHaveBeenCalledWith("template", {
            version: template.version,
            guest: { name: template.title, maker: "Sara", signIn: expect.any(Function) },
        });
        expect(signIn).not.toHaveBeenCalled();
    });

    it("tries the card that did not open again, not the next page", async () => {
        detail.mockRejectedValueOnce(new Error("offline"));
        mount();
        await arrived(quiz.title);
        await click("Open");
        await arrived(words.offline);
        const reads = page.mock.calls.length;
        await byLabel(words.retry);
        await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
        expect(page.mock.calls.length).toBe(reads);
        expect(text()).not.toContain(words.offline);
    });

    it("never opens or leaves the title of a refused or republished version", async () => {
        detail.mockResolvedValue({ item: { ...quiz, version: 4 } });
        mount();
        await arrived(quiz.title);
        await click("Open");
        await arrived(words.gone);
        expect(text()).not.toContain(quiz.title);
        expect(open).not.toHaveBeenCalled();
        expect(detail).toHaveBeenCalledWith({ listingId: quiz.listingId });
    });

    it("records a visible impression and an open with opaque IDs only, even if measurement is down", async () => {
        // The article and the lazily mounted picture each observe their own visibility.
        type Observer = (entries: { isIntersecting: boolean }[]) => void;
        const observers = new Set<Observer>();
        const visible: Observer = (entries) => observers.forEach((notify) => notify(entries));
        const disconnect = vi.fn();
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(private readonly notify: Observer) {}
                observe() {
                    observers.add(this.notify);
                }
                disconnect() {
                    observers.delete(this.notify);
                    disconnect();
                }
            }
        );
        mount();
        await arrived(quiz.title);
        visible([{ isIntersecting: false }]);
        expect(post.mock.calls.filter(([path]) => path === "discover/measure")).toHaveLength(0);
        visible([{ isIntersecting: true }]);
        await click("Open");
        await vi.waitFor(() =>
            expect(post.mock.calls.filter(([path]) => path === "discover/measure")).toEqual([
                ["discover/measure", { listingId: quiz.listingId, action: "impression" }],
                ["discover/measure", { listingId: quiz.listingId, action: "open" }],
            ])
        );
        expect(disconnect).toHaveBeenCalled();
        expect(open).toHaveBeenCalledOnce();
        expect(text()).not.toContain(words.offline);
    });

    it("shows Undo only on a confirmed star, undoes the same subject, and never claims a failed save", async () => {
        mount();
        await arrived(quiz.title);
        await click("Menu");
        await click("Star");
        await arrived(words.undo);
        expect(save).toHaveBeenCalledWith({ kind: "artifact", subjectId: "quiz", starred: true });
        await click("Undo");
        await vi.waitFor(() =>
            expect(save).toHaveBeenLastCalledWith({ kind: "artifact", subjectId: "quiz", starred: false })
        );
        expect(text()).not.toContain(words.undo);
        save.mockRejectedValue(new Error("offline"));
        await click("Menu");
        await click("Star");
        await arrived(words.offline);
        expect(text()).not.toContain(words.undo);
    });

    it("shows controls on the open listed version alone and keeps report text on a failed submission", async () => {
        const actions = new OpenActions({ target: list, props: { id: "quiz", version: 1 } });
        view = actions;
        await vi.waitFor(() => expect(detail).toHaveBeenCalledOnce());
        expect(list.querySelector('[data-testid="discoverReport"]')).toBeNull();
        actions.$set({ version: 3 });
        await arrived(words.report);
        await click("Report");
        expect(text()).toContain(words.privateReport);
        expect(list.querySelectorAll("input[type=radio]")).toHaveLength(5);
        expect(find('[data-testid="discoverSend"]').disabled).toBe(true);
        find('input[value="scam"]').click();
        const input = find<HTMLTextAreaElement>("textarea");
        expect(input.maxLength).toBe(REPORT_MAX);
        input.value = "  Fake sign-in  ";
        input.dispatchEvent(new Event("input"));
        await tick();
        report.mockRejectedValueOnce(new Error("offline"));
        await click("Send");
        await arrived(words.offline);
        expect(text()).not.toContain(words.sent);
        expect(input.value.trim()).toBe("Fake sign-in");
        await click("Send");
        await arrived(words.sent);
        expect(report).toHaveBeenLastCalledWith({ listingId: quiz.listingId, reason: "scam", text: "Fake sign-in" });
        expect(list.querySelector("dialog")).toBeNull();
    });

    it("opens the new private copy once, with the approved version and no source chat", async () => {
        const result = { ...quiz, id: "copy", version: 1, kind: "app", makerName: "Scout" };
        const create = vi.fn().mockResolvedValue({ artifact: result });
        post.mockImplementation((path, body) => (path === "quiz/copy" ? create(body) : detail(body)));
        view = new OpenActions({ target: list, props: { id: "quiz", version: 3, canCopy: true } });
        await arrived(words.myCopy);
        const copy = find('[data-testid="discoverCopy"]');
        copy.click();
        copy.click();
        await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
        expect(create).toHaveBeenCalledOnce();
        expect(create).toHaveBeenCalledWith({ version: 3 });
        expect(open).toHaveBeenCalledWith(
            { id: "copy", version: 1, kind: "app", title: quiz.title, maker: "Scout" },
            undefined
        );
    });

    it("never offers a disallowed copy or opens a replacement when the copy fails", async () => {
        const actions = new OpenActions({ target: list, props: { id: "quiz", version: 3, canCopy: false } });
        view = actions;
        await arrived(words.report);
        expect(text()).not.toContain(words.myCopy);
        actions.$set({ canCopy: true });
        await arrived(words.myCopy);
        post.mockRejectedValueOnce(new Error("refused"));
        await click("Copy");
        await arrived(words.copyFailed);
        expect(open).not.toHaveBeenCalled();
        expect(text()).toContain(words.report);
    });

    it("keeps Library and private rows out of a visitor’s Discover window", async () => {
        session.token = "guest";
        view = new GalleryWindow({ target: list, props: { visible: true } });
        await byLabel("Discover");
        await arrived(quiz.title);
        expect(Array.from(list.querySelectorAll("nav button"), (button) => button.textContent?.trim())).toEqual([
            "Discover",
            "Yours",
        ]);
        expect(post.mock.calls.some(([path]) => path === "discover/starred")).toBe(false);
    });

    it("drops the previous account's late Starred result", async () => {
        post.mockImplementationOnce(() => {
            session.token = "visitor";
            return { items: [quiz], next: null };
        });
        await expect(getStarred()).rejects.toThrow("Session changed");
    });

    it("uses the Arabic week labels, shelf, search and report text and renders right to left", async () => {
        const { setLocale } = await import("../../../i18n/i18n-svelte");
        setLocale("ar-SA");
        expect(arabic.details?.sections?.thisWeek).toBe("هذا الأسبوع");
        expect(arabic.details?.sections?.lastWeek).toBe("الأسبوع الماضي");
        mount();
        await arrived(quiz.title);
        expect(find("section").dir).toBe("rtl");
        expect(text()).toContain("ألعاب");
        expect(find<HTMLInputElement>("input").placeholder).toBe(discoverWords("ar").search);
        await click("Menu");
        await click("Report");
        expect(find("dialog").dir).toBe("rtl");
        expect(text()).toContain(discoverWords("ar").privateReport);
    });
});
