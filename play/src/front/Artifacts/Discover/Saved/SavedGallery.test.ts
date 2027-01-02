import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { galleryRequest, type Yours } from "../../../../common/SavedGallery";
import { savedWords } from "../../../../i18n/savedGallery";
import Discover from "../Discover.svelte";
import OpenActions from "../OpenActions.svelte";
import { starChanged } from "../model";
import { modalVisibilityStore } from "../../../Stores/ModalStore";
import { openedFromChat } from "../../../Stores/CoWebsiteStore";
import SavedTabs from "./SavedTabs.svelte";
import MakerVisit from "./MakerVisit.svelte";
import ListedCard from "./ListedCard.svelte";
import { requestedMaker } from "./navigation";
import {
    asCard,
    copyPublicAddress,
    itemCount,
    listCollections,
    toggleEntry,
    type Collection,
    type Entry,
    type Maker,
} from "./api";

const fixture = vi.hoisted(() => ({
    post: vi.fn(),
    open: vi.fn(),
    signIn: vi.fn(),
    share: vi.fn(),
    gallery: vi.fn(),
    pin: vi.fn(),
    editProfile: vi.fn(),
    savePin: vi.fn(),
    sharePanel: vi.fn(),
    orbit: true,
    signedIn: true,
    token: "session",
}));
vi.mock("../../../../i18n/i18n-svelte", () => ({ locale: writable("en-US") }));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: {
        isLogged: () => fixture.signedIn,
        getAuthToken: () => fixture.token,
        identifierOf: (token: string) => token.split(":")[0],
    },
}));
vi.mock("../../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.example/" }));
vi.mock("../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://game.example/" }));
vi.mock("../target", () => ({ openCard: fixture.open, signIn: fixture.signIn }));
vi.mock("../open", () => ({ openDiscover: fixture.gallery }));
// A Brick's picture may be a drawn avatar, which reaches much of the game
vi.mock("../../../Chat/Bricks/BrickPicture.svelte", async () => ({
    default: (await import("../../../Components/Cowebsites/ArtifactTestStub.svelte")).default,
}));
vi.mock("../../../Chat/Bricks/BrickChat", () => ({ openBrickChat: vi.fn() }));
vi.mock("../../DailyPublishing/calendar", () => ({ openProject: fixture.pin }));
vi.mock("../../DailyPublishing/api", () => ({
    loadProfile: vi.fn(),
    savePin: fixture.savePin,
    accountNow: () => "omar",
}));
vi.mock("../../Share/open", () => ({ openSharePanel: fixture.sharePanel }));
vi.mock("../../../external-modules/admin-api/index", () => ({
    canOpenOrbit: () => fixture.orbit,
    openOrbitPage: fixture.editProfile,
}));
vi.mock("../../../Chat/Components/UserList/PersonNavigation", () => ({ EDIT_VISIT_CARD_PAGE: "/admin/profile" }));

const w = savedWords("en");
const page: Entry = {
    kind: "artifact",
    subjectId: "quiz",
    title: "Pixel Quiz",
    version: 3,
    listingId: "listed-page",
    epoch: 1,
    makerName: "Sara",
    makerHandle: "sara",
    brickName: "Midas",
    artifactKind: "app",
    reviewReplacement: false,
    unavailable: false,
};
const template: Entry = {
    ...page,
    kind: "brick_template",
    listingId: "listed-template",
    artifactKind: null,
    subjectId: "music",
    title: "Music companion",
    makerName: "Omar",
    makerHandle: null,
};
const privateCollection: Collection = {
    id: "one",
    title: "Game night",
    intro: "For friends",
    state: "private",
    entries: [page, template],
    curated: false,
};
const curated: Collection = {
    ...privateCollection,
    id: "arcade",
    curated: true,
    state: "public",
    title: "Friday Arcade",
    entries: [page],
};
const creation = (id: string, over: Partial<Yours["items"][number]> = {}): Yours["items"][number] => ({
    id,
    title: id,
    kind: "app",
    version: 4,
    botId: "scout",
    botName: "Scout",
    openScope: "me",
    published: false,
    teams: [],
    ...over,
});
const yours: Yours = {
    handle: "omar",
    name: "Omar",
    bio: "I build quizzes.",
    links: [],
    picture: [],
    open: true,
    nameOff: false,
    bricks: [{ id: "scout", name: "Scout", made: 3 }],
    items: [
        creation("Sky Harbor", {
            openScope: "link",
            published: true,
            discover: { state: "on_discover", shelf: { en: "Games", ar: "ألعاب" }, version: 3 },
        }),
        creation("Lantern Run", { discover: { state: "not_listed" } }),
        creation("Packing list", { teams: ["Studio"] }),
    ],
    total: 8,
    next: 3,
};
const maker: Maker = {
    name: "Sara",
    handle: "sara",
    bio: "I make small games.",
    picture: ["https://play.example/woka.png"],
    items: [page, template],
    collections: [{ ...curated, curated: false, state: "public" }],
    pin: { artifactId: "quiz", title: "Pixel Quiz", why: "A new ending", kind: "app", version: 3 },
};
const refusals: Record<string, string> = {};
const cursor = { listedAt: "2026-12-15", listingId: "last" };
let view: { $destroy: () => void } | undefined;
let current: Collection;

function mount() {
    const gallery = new Discover({ target: document.body, props: { visible: true } });
    view = gallery;
    return gallery;
}
function mountYours() {
    const gallery = new SavedTabs({
        target: document.body,
        props: { home: true, yours: true, visible: true, onOpen: fixture.open },
    });
    view = gallery;
    return gallery;
}
function lookup(name: string): HTMLButtonElement | undefined {
    return Array.from(document.querySelectorAll("button")).find(
        (node) =>
            node.dataset.testid === name ||
            node.getAttribute("aria-label") === name ||
            node.textContent?.trim() === name
    );
}
function required(name: string) {
    const element = lookup(name);
    if (!element) throw new Error("Missing button " + name);
    return element;
}
async function click(name: string) {
    await vi.waitFor(() => expect(lookup(name), name).toBeDefined(), { interval: 5, timeout: 550 });
    required(name).click();
    await tick();
}
const shown = (text: string) =>
    vi.waitFor(() => expect(document.body.textContent).toContain(text), { interval: 5, timeout: 550 });
async function input(index: number, value: string) {
    const field = document.querySelectorAll("input")[index];
    field.value = value;
    field.dispatchEvent(new Event("input"));
    await tick();
}
async function openMine() {
    mountYours();
    await click("myCollections");
    await shown(current.title);
    document.querySelector<HTMLButtonElement>("button.row")?.click();
    await vi.waitFor(() => expect(document.querySelector(".saved-gallery h2")?.textContent).toBe(current.title));
}
function called(action: string) {
    return fixture.post.mock.calls.filter(([, body]) => body.action === action).map(([, body]) => body);
}

beforeEach(async () => {
    await import("../../ArtifactApi");
    vi.resetAllMocks();
    fixture.token = "session";
    fixture.signedIn = true;
    fixture.orbit = true;
    modalVisibilityStore.set(false);
    current = { ...privateCollection };
    for (const action of Object.keys(refusals)) delete refusals[action];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: fixture.share } });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        try {
            if (typeof init.body !== "string") throw new Error("Expected JSON");
            const result = await fixture.post(url.split("/artifacts/")[1], JSON.parse(init.body));
            return { ok: true, json: () => Promise.resolve(result) };
        } catch (error) {
            return {
                ok: false,
                status: (error as { status?: number })?.status ?? 503,
                json: () => Promise.resolve({ error: (error as { code?: string })?.code ?? "refused" }),
            };
        }
    });
    fixture.post.mockImplementation((path: string, body) => {
        if (path === "discover/shelves") return { shelves: [{ id: "new", label: { en: "New", ar: "جديد" } }] };
        if (path === "discover/page") return { items: [asCard(page)], next: null };
        if (path === "discover/starred")
            return body.after
                ? { items: [{ ...asCard(template), starred: true }], next: null }
                : { items: [{ ...asCard(page), starred: true }], next: cursor };
        if (path === "discover/detail")
            return { item: asCard(body.listingId === template.listingId ? template : page), collections: [] };
        if (path === "makers") {
            return body.action === "yours" ? { yours } : { maker };
        }
        if (path === "owned")
            return {
                artifacts: [{ id: "maze", title: "Moon Maze", kind: "app", makerName: "Midas", owner: null }],
                total: 1,
                next: null,
            };
        if (path !== "collections") throw new Error("Unknown route");
        const refusal = refusals[body.action as string];
        if (refusal) throw Object.assign(new Error("Refused"), { status: 409, code: refusal });
        switch (body.action) {
            case "curated":
                return { collections: [curated] };
            case "mine":
                return { collections: [current] };
            case "get":
                return { collection: body.id === curated.id ? curated : current };
            case "remove":
                current = { ...current, entries: current.entries.filter((e) => e.subjectId !== body.subjectId) };
                break;
            case "save":
                current = { ...current, title: body.title, intro: body.intro };
                break;
            case "publish":
            case "replace":
                current = { ...current, state: "checking" };
                break;
            case "private":
                current = { ...current, state: "private" };
                break;
            case "delete":
                return { deleted: true };
            case "create":
                current = { ...current, id: "new", title: body.title, intro: body.intro, entries: [] };
                break;
            case "add":
                current = { ...current, entries: [page] };
                break;
            default:
                throw new Error("Unknown action");
        }
        return { collection: current };
    });
});

afterEach(() => {
    view?.$destroy();
    view = undefined;
    document.body.innerHTML = "";
    Reflect.deleteProperty(navigator, "clipboard");
    vi.unstubAllGlobals();
});

describe("Saving in Discover", () => {
    it("keeps management in Yours, with Starred before collections and no team shelf", async () => {
        const gallery = mountYours();
        await shown(current.title);
        await shown(page.title);
        const body = document.body.textContent ?? "";
        expect(body.indexOf(page.title)).toBeLessThan(body.indexOf(current.title));
        expect(body).toContain("Private · 2 items");
        expect(called("curated")).toHaveLength(0);
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await shown(current.intro);
        await click("savedBack");
        await shown(current.title);
        gallery.$set({ visible: false });
        await tick();
        fixture.signedIn = false;
        gallery.$set({ visible: true });
        await tick();
        expect(document.body.textContent).not.toContain(current.title);
        expect(lookup("myCollections")).toBeUndefined();
    });
    it("counts items in the viewer’s language without counting only one kind", () => {
        expect(itemCount(curated, "en-US")).toBe("1 item");
        expect(itemCount(current, "ar-SA")).toBe("عنصران");
        expect(itemCount({ ...current, entries: [page, template, page] }, "ar-SA")).toContain("عناصر");
    });
    it("keeps both kinds in a private view and replays the keyset cursor on return", async () => {
        const gallery = mount();
        await click("savedStarred");
        await shown(w.privateStars);
        await click(w.more);
        await shown(template.title);
        expect(document.body.textContent).toContain(page.title);
        expect(fixture.post).toHaveBeenCalledWith("discover/starred", { after: cursor });
        gallery.$set({ visible: false });
        await tick();
        expect(document.body.textContent).not.toContain(template.title);
        gallery.$set({ visible: true });
        await shown(template.title);
        const before = fixture.post.mock.calls.length;
        starChanged("artifact", "quiz", false);
        await vi.waitFor(() =>
            expect(fixture.post.mock.calls.slice(before)).toContainEqual(["discover/starred", { after: undefined }])
        );
    });
    it("lets guests browse curated work, without private rows or collection writes", async () => {
        fixture.signedIn = false;
        mount();
        await shown(curated.title);
        expect(lookup("savedStarred")).toBeUndefined();
        expect(lookup("myCollections")).toBeUndefined();
        expect(fixture.post.mock.calls.map(([path]) => path)).not.toContain("discover/starred");
        await click("discoverMenu");
        await click("collectionAdd");
        await click(w.signIn);
        // A late private read must not slip past the guest prompt.
        await vi.dynamicImportSettled();
        expect(fixture.signIn).toHaveBeenCalledOnce();
        expect(called("mine")).toHaveLength(0);
        expect(called("add")).toHaveLength(0);
    });
    it("opens the team row read-only and checks the version before showing the address", async () => {
        mount();
        await shown(curated.title);
        expect(lookup("myCollections")).toBeUndefined();
        expect(lookup("myMakerPage")).toBeUndefined();
        expect(called("mine")).toHaveLength(0);
        await click("curatedCollection");
        await shown(w.byTeam);
        expect(lookup("collectionEdit")).toBeUndefined();
        expect(lookup("collectionMore")).toBeUndefined();
        await click("collectionEntry");
        expect(fixture.open).toHaveBeenCalledWith(expect.objectContaining({ listingId: page.listingId, version: 3 }));
        await click("collectionShare");
        await shown(w.anyone);
        await click(w.copyLink);
        await shown(w.linkCopied);
        expect(fixture.share).toHaveBeenCalledWith("https://orbit.example/collections/arcade");
        expect(called("get")).toHaveLength(2);
    });
    it("starts the copy inside the tap, and hands it the address once Orbit has answered", async () => {
        // Safari refuses a copy that starts after a request, so what counts is that it was asked for by then
        const written: Promise<Blob>[] = [];
        const write = vi.fn(async ([item]: { data: Record<string, Promise<Blob>> }[]) => {
            written.push(item.data["text/plain"]);
            await item.data["text/plain"];
        });
        vi.stubGlobal(
            "ClipboardItem",
            class {
                constructor(public data: Record<string, Promise<Blob>>) {}
            }
        );
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { write, writeText: fixture.share },
        });
        const copying = copyPublicAddress({ collection: curated });
        expect(write).toHaveBeenCalledOnce();
        await expect(copying).resolves.toEqual({
            address: "https://orbit.example/collections/arcade",
            copied: true,
        });
        const reader = new FileReader();
        reader.readAsText(await written[0]);
        await vi.waitFor(() => expect(reader.result).toBe("https://orbit.example/collections/arcade"));
        expect(fixture.share).not.toHaveBeenCalled();
    });
    it("shows the whole address, with no error, when the browser refuses to copy", async () => {
        fixture.share.mockRejectedValue(new DOMException("Refused", "NotAllowedError"));
        mount();
        await click("curatedCollection");
        await click("collectionShare");
        await click(w.copyLink);
        await shown(w.keysToCopy.replace("{keys}", "Ctrl+C"));
        expect(document.querySelector('[data-testid="savedAddress"]')?.textContent).toBe(
            "https://orbit.example/collections/arcade"
        );
        expect(document.querySelector('[role="alert"]')).toBeNull();
    });
    it("shows no address when the collection is not public any more", async () => {
        mount();
        await click("curatedCollection");
        await shown(w.byTeam);
        refusals.get = "refused";
        await click("collectionShare");
        await shown(w.failed);
        expect(document.querySelector('[data-testid="savedAddress"]')).toBeNull();
        expect(fixture.share).not.toHaveBeenCalled();
    });
    it("keeps Escape in the picker, away from the window behind it", async () => {
        mount();
        await click("discoverMenu");
        await click("collectionAdd");
        await shown(w.privateNote);
        const behind = vi.fn();
        window.addEventListener("keydown", behind);
        try {
            const press = (key: string) =>
                document
                    .querySelector("dialog button")
                    ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
            press("Escape");
            expect(behind).not.toHaveBeenCalled();
            press("Tab");
            expect(behind).toHaveBeenCalledOnce();
        } finally {
            window.removeEventListener("keydown", behind);
        }
        document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true }));
        await tick();
        expect(document.querySelector("dialog")).toBeNull();
    });
    it("takes the keyboard along into a page, and back to the list it came from", async () => {
        mountYours();
        await shown(w.yourCollections);
        required("myCollections").focus();
        await click("myCollections");
        await vi.waitFor(() => expect(document.activeElement).toBe(required("savedBack")));
        await click("savedBack");
        await vi.waitFor(() => expect(document.activeElement).toBe(required("myCollections")));
    });
    it("goes back one step from a collection on a page that was opened from a link", async () => {
        const panel = new SavedTabs({
            target: document.body,
            props: { home: false, visible: true, focus: { maker: "sara" }, onOpen: fixture.open },
        });
        view = panel;
        await shown(maker.bio);
        const tile = () => document.querySelector<HTMLButtonElement>("button.row");
        tile()?.focus();
        tile()?.click();
        await vi.waitFor(() => expect(document.body.textContent).not.toContain(maker.bio));
        await vi.waitFor(() => expect(document.activeElement).toBe(required("savedBack")));
        await click("savedBack");
        // Back on the person's page, on what was tapped there
        await vi.waitFor(() => expect(document.activeElement).toBe(tile()));
    });
    it("leaves the keyboard where it is when a maker page is asked for from outside", async () => {
        const outside = document.body.appendChild(document.createElement("button"));
        mountYours();
        await shown(w.yourCollections);
        outside.focus();
        requestedMaker.set("sara");
        await shown(maker.bio);
        expect(document.activeElement).toBe(outside);
        outside.blur();
        requestedMaker.set("sara");
        await tick();
        await tick();
        expect(document.activeElement).toBe(document.body);
    });
    it("creates from a card and adds only the selected subject and version", async () => {
        mount();
        await click("discoverMenu");
        await click("collectionAdd");
        await shown(w.privateNote);
        expect(document.querySelector("dialog .choice")?.textContent).toContain("Private · 2 items");
        document.querySelectorAll<HTMLButtonElement>("dialog button.row")[1].click();
        await tick();
        await input(1, "Puzzle week");
        await click(w.create);
        await shown("Puzzle week");
        await vi.waitFor(() =>
            expect(called("add")).toEqual([
                { action: "add", id: "new", kind: "artifact", subjectId: "quiz", version: 3 },
            ])
        );
        expect(called("create")).toEqual([{ action: "create", title: "Puzzle week", intro: "" }]);
        expect(called("publish")).toHaveLength(0);
    });
    it("keeps the open page picker usable for a private original absent from Discover", async () => {
        fixture.post.mockRejectedValueOnce({ status: 404 });
        view = new OpenActions({ target: document.body, props: { id: "quiz", version: 3 } });
        await click("collectionAdd");
        await shown("Game night");
        const toggle = document.querySelector<HTMLButtonElement>("dialog button[aria-pressed=true]");
        expect(toggle).toBeTruthy();
        toggle?.click();
        await vi.waitFor(() =>
            expect(called("remove")).toEqual([{ action: "remove", id: "one", kind: "artifact", subjectId: "quiz" }])
        );
    });
    it("submits a chat hint for an open nearby page and keeps it out of Orbit's edit body", async () => {
        current = { ...current, entries: [] };
        const chat = { kind: "nearby" as const, ref: "test-room" };
        view = new OpenActions({ target: document.body, props: { id: "quiz", version: 3, chat } });
        await click("collectionAdd");
        await shown("Game night");
        document.querySelector<HTMLButtonElement>("dialog button.choice")?.click();
        await vi.waitFor(() => expect(called("add")[0]?.chat).toEqual(chat));
        const parsed = galleryRequest("collections", called("add")[0], true);
        expect(parsed?.chat).toEqual(chat);
        expect(parsed?.body).not.toHaveProperty("chat");
        expect(
            galleryRequest("collections", { ...called("add")[0], chat: { ...chat, inChat: true } }, true)
        ).toBeUndefined();
    });
    it("keeps every edit until Done, and Cancel drops it all", async () => {
        await openMine();
        await click("collectionEdit");
        await input(0, "New name");
        await click("editRemove");
        await click("editCancel");
        await shown("Game night");
        expect(document.body.textContent).toContain(page.title);
        await click("collectionEdit");
        // Nothing was changed, so Done sends nothing
        await click("editDone");
        await shown(current.intro);
        expect(called("save")).toHaveLength(0);
        expect(called("rename")).toHaveLength(0);
        expect(called("remove")).toHaveLength(0);
    });
    it("saves the title, the order and what was taken out in one Done", async () => {
        current = { ...current, entries: [page, template, { ...page, subjectId: "maze", title: "Moon Maze" }] };
        await openMine();
        await click("collectionEdit");
        await input(0, "New name");
        const handle = () => document.querySelectorAll<HTMLButtonElement>('[data-testid="editDrag"]');
        const moving = handle()[0];
        moving.focus();
        moving.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
        await shown(w.movedTo.replace("{title}", page.title).replace("{n}", "2").replace("{total}", "3"));
        // The keyboard stays on the row that moved
        await vi.waitFor(() => expect(document.activeElement).toBe(handle()[1]));
        document.querySelectorAll<HTMLButtonElement>('[data-testid="editRemove"]')[2].click();
        await tick();
        expect(called("save")).toHaveLength(0);
        await click("editDone");
        await vi.waitFor(() =>
            expect(called("save")).toEqual([
                {
                    action: "save",
                    id: "one",
                    title: "New name",
                    intro: current.intro,
                    entries: [
                        { kind: "brick_template", subjectId: "music" },
                        { kind: "artifact", subjectId: "quiz" },
                    ],
                    removed: [{ kind: "artifact", subjectId: "maze" }],
                },
            ])
        );
        const sent = galleryRequest("collections", called("save")[0], true);
        expect(sent?.body).toEqual(called("save")[0]);
    });
    it("keeps the edits on screen when Done is refused", async () => {
        refusals.save = "changed";
        await openMine();
        await click("collectionEdit");
        await input(0, "New name");
        await click("editDone");
        await shown(w.changed);
        expect(document.querySelector("input")?.value).toBe("New name");
    });
    it("adds your own work from the edit screen and saves it with Done", async () => {
        await openMine();
        await click("collectionEdit");
        await click("editAdd");
        await click("addChoice");
        expect(called("save")).toHaveLength(0);
        await click("editDone");
        await vi.waitFor(() =>
            expect(called("save")[0]?.entries).toContainEqual({ kind: "artifact", subjectId: "maze", add: true })
        );
    });
    it("deletes only after a second confirmation, from the menu", async () => {
        await openMine();
        expect(lookup(w.delete)).toBeUndefined();
        await click("collectionMore");
        expect(lookup("collectionPrivate")).toBeUndefined();
        await click("collectionDelete");
        expect(called("delete")).toHaveLength(0);
        await click(w.cancel);
        expect(lookup("confirmDelete")).toBeUndefined();
        await click("collectionMore");
        await click("collectionDelete");
        await click("confirmDelete");
        await vi.waitFor(() => expect(called("delete")).toEqual([{ action: "delete", id: "one" }]));
    });
    it("offers the link only once the check has passed, and makes private from the menu", async () => {
        await openMine();
        await click("collectionShare");
        await shown(w.onlyYou);
        expect(document.querySelector('[data-testid="savedAddress"]')).toBeNull();
        await click(w.publish);
        await shown(w.linkAfterCheck);
        expect(lookup(w.copyLink)).toBeUndefined();
        document.querySelector("dialog")?.dispatchEvent(new Event("close"));
        await tick();
        await click("collectionMore");
        await click("collectionPrivate");
        await shown(w.private);
        expect(called("private")).toEqual([{ action: "private", id: "one" }]);
    });
    it("shows the owner what is waiting, and visitors nothing to manage", async () => {
        current = { ...current, state: "public", entries: [{ ...page, reviewReplacement: true }] };
        await openMine();
        await shown(w.newForOwner);
        await click("collectionEntry");
        await shown(w.hiddenUntil.replace("{collection}", current.title));
        expect(called("replace")).toHaveLength(0);
        await click("reviewOpen");
        expect(fixture.open).toHaveBeenCalledWith(expect.objectContaining({ version: 3, subjectId: "quiz" }));
        expect(called("replace")).toHaveLength(0);
        // The sheet is gone, so it does not cover what was opened
        expect(document.querySelector("dialog")).toBeNull();
    });
    it("replaces a public choice with what Orbit requires, through the pusher's own request and answer shapes", async () => {
        // Orbit #1143 (decide in lib/discover-collections.ts): a public or curated choice is replaced only by naming
        // the listing and epoch there are now. The pusher drops whatever its two shapes do not carry.
        const now = { ...page, version: 4, listingId: "listed-again", epoch: 7 };
        const answer = () => ({ collection: { ...current, state: "public", entries: [{ ...now }] } });
        current = { ...current, state: "public", entries: [{ ...now, reviewReplacement: true }] };
        const orbit = vi.fn((body: Record<string, unknown>) => {
            if (body.action === "mine") return { collections: [current] };
            if (body.action !== "replace" || body.listingId !== now.listingId || body.epoch !== now.epoch)
                throw Object.assign(new Error("Refused"), { status: 409 });
            current = answer().collection as Collection;
            return answer();
        });
        fixture.post.mockImplementation((path: string, body) => {
            if (path === "discover/shelves") return { shelves: [] };
            if (path === "discover/page" || path === "discover/starred") return { items: [], next: null };
            if (path === "discover/detail") return { item: asCard(now), collections: [] };
            if (body.action === "curated") return { collections: [] };
            const request = galleryRequest("collections", body, true);
            if (!request) throw Object.assign(new Error("Invalid"), { status: 400 });
            return request.output.parse(orbit(request.body));
        });
        await openMine();
        await click("collectionEntry");
        await click(w.useNew);
        await vi.waitFor(() => expect(lookup(w.useNew)).toBeUndefined());
        expect(orbit).toHaveBeenCalledWith(expect.objectContaining({ listingId: "listed-again", epoch: 7 }));
        expect(document.body.textContent).not.toContain(w.publicRule);
    });
    it("asks for a new look when the page changed before Use new version was tapped", async () => {
        current = { ...current, state: "public", entries: [{ ...page, reviewReplacement: true }] };
        await openMine();
        await click("collectionEntry");
        refusals.replace = "changed";
        await click(w.useNew);
        await shown(w.reviewAgain);
        expect(lookup(w.useNew)).toBeUndefined();
        expect(document.body.textContent).not.toContain(w.publicRule);
        expect(document.body.textContent).not.toContain(w.changed);
        expect(called("replace")).toHaveLength(1);
    });
    it.each([
        ["not_listed", w.publicRule],
        ["changed", w.changed],
        ["refused", w.notSaved],
    ])("says why publishing was refused (%s)", async (code, words) => {
        refusals.publish = code;
        await openMine();
        await click("collectionShare");
        await click(w.publish);
        await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe(words));
    });
    it("credits the person with the Brick, whichever Orbit names, and a template to its maker", async () => {
        current = {
            ...current,
            entries: [
                page,
                { ...page, subjectId: "maze", title: "Moon Maze", makerName: null, makerHandle: null },
                template,
            ],
        };
        await openMine();
        const credits = Array.from(document.querySelectorAll('[data-testid="collectionEntry"] small'), (node) =>
            node.textContent?.trim()
        );
        expect(credits).toEqual(["Sara with Midas Brick", "Midas Brick", "Omar"]);
    });
    it.each([
        ["full", w.full],
        ["too_many", w.tooMany],
    ])("says which limit was reached (%s)", async (code, words) => {
        current = { ...current, entries: [] };
        refusals[code === "full" ? "add" : "create"] = code;
        view = new OpenActions({ target: document.body, props: { id: "quiz", version: 3 } });
        await click("collectionAdd");
        await shown("Game night");
        if (code === "full") document.querySelector<HTMLButtonElement>("dialog button.row")?.click();
        else {
            document.querySelectorAll<HTMLButtonElement>("dialog button.row")[1].click();
            await tick();
            await input(0, "One more");
            await click(w.create);
        }
        await shown(words);
    });
    it("offers only removal for a changed item that is gone", async () => {
        current = {
            ...current,
            state: "public",
            entries: [{ ...page, title: "", reviewReplacement: true, unavailable: true }],
        };
        await openMine();
        await click("collectionEntry");
        expect(lookup(w.useNew)).toBeUndefined();
        expect(lookup("reviewOpen")).toBeUndefined();
        await click(w.removeFrom);
        await vi.waitFor(() =>
            expect(called("remove")).toEqual([{ action: "remove", id: "one", kind: "artifact", subjectId: "quiz" }])
        );
        expect(called("replace")).toHaveLength(0);
    });
    it("blocks private, checking and withdrawn addresses without publishing anything", async () => {
        const hidden = ["private", "checking", "cant_verify", "needs_changes"] as const;
        await Promise.all(
            hidden.map((state) => expect(copyPublicAddress({ collection: { ...current, state } })).rejects.toThrow())
        );
        expect(fixture.post).not.toHaveBeenCalled();
        await expect(copyPublicAddress({ collection: { ...current, state: "public" } })).rejects.toThrow();
        expect(fixture.share).not.toHaveBeenCalled();
        expect(called("publish")).toHaveLength(0);
    });
    it("allows overlapping subject IDs of different kinds", async () => {
        await toggleEntry(current, { kind: "brick_template", subjectId: "quiz", version: 1 });
        expect(called("add")).toEqual([
            { action: "add", id: "one", kind: "brick_template", subjectId: "quiz", version: 1 },
        ]);
    });
    it("drops a private read that crossed a session boundary", async () => {
        fixture.post.mockImplementationOnce(() => {
            fixture.token = "another";
            return { collections: [current] };
        });
        await expect(listCollections("mine")).rejects.toThrow("Session changed");
    });
});

describe("Maker visibility", () => {
    it("opens a maker in the gallery from the chosen name and returns without exposing an identifier", async () => {
        mount();
        await click("discoverMakerName");
        await shown(maker.bio);
        expect(called("get")).toContainEqual({ action: "get", handle: maker.handle });
        expect(document.body.textContent).toContain("A new ending");
        expect(document.querySelectorAll('[data-testid="publicMaker"] [data-testid="discoverCard"]')).toHaveLength(1);
        document.querySelector<HTMLButtonElement>("button.pin")?.click();
        expect(fixture.pin).toHaveBeenCalledWith(expect.objectContaining({ artifactId: "quiz", version: 3 }));
        expect(document.body.textContent).toContain(template.title);
        expect(document.body.textContent).toContain(curated.title);
        expect(document.querySelector('[data-testid="discoverSearch"]')).toBeNull();
        await click("savedBack");
        expect(document.querySelector('[data-testid="discoverSearch"]')).toBeTruthy();
    });
    it("shows your own page on Yours, and Edit opens your Orbit profile", async () => {
        mountYours();
        await shown(yours.bio);
        expect(called("yours")).toEqual([{ action: "yours", limit: 6 }]);
        // Nothing is typed or saved in the game: the words are your Orbit profile
        expect(document.querySelector("input")).toBeNull();
        await click("editMyPage");
        await vi.waitFor(() => expect(fixture.editProfile).toHaveBeenCalledWith("/admin/profile"));
        expect(called("me")).toEqual([]);
        expect(called("save")).toEqual([]);
    });
    it("shows what others see, with nothing to edit there", async () => {
        mountYours();
        await click("seeAsOthers");
        await shown(maker.bio);
        expect(called("preview")).toEqual([{ action: "preview" }]);
        expect(lookup("editMyPage")).toBeUndefined();
        await click("savedBack");
        await shown(yours.bio);
    });
    it("reads your own page again when Orbit closes, and nobody else's", async () => {
        mountYours();
        await shown(yours.bio);
        modalVisibilityStore.set(true);
        await tick();
        expect(called("yours")).toHaveLength(1);
        modalVisibilityStore.set(false);
        await vi.waitFor(() => expect(called("yours")).toHaveLength(2));
        view?.$destroy();
        document.body.innerHTML = "";
        mount();
        await click("discoverMakerName");
        await shown(maker.bio);
        expect(lookup("editMyPage")).toBeUndefined();
        modalVisibilityStore.set(true);
        modalVisibilityStore.set(false);
        await tick();
        expect(called("get")).toHaveLength(1);
        expect(called("yours")).toHaveLength(2);
    });
    it("offers no Edit where Orbit can't be opened", async () => {
        fixture.orbit = false;
        mountYours();
        await shown(yours.bio);
        expect(lookup("editMyPage")).toBeUndefined();
    });
    it("shows a person's web links, and nothing that is not one", async () => {
        const links = [
            { label: "Site", url: "https://sara.studio" },
            { label: "Bad", url: "javascript:alert(1)" },
        ];
        const orbit = fixture.post.getMockImplementation();
        fixture.post.mockImplementation((path: string, body) =>
            body.action === "preview" ? { maker: { ...maker, links } } : orbit?.(path, body)
        );
        mountYours();
        await click("seeAsOthers");
        await shown("Site");
        const anchors = [...document.querySelectorAll<HTMLAnchorElement>('[data-testid="publicMaker"] .links a')];
        expect(anchors.map((a) => [a.textContent, a.href, a.rel, a.target])).toEqual([
            ["Site", "https://sara.studio/", "noopener noreferrer nofollow ugc", "_blank"],
        ]);
    });
    it("reads by visit UUID, reuses the public pin and opens the same artifact window", async () => {
        const close = vi.fn();
        view = new MakerVisit({ target: document.body, props: { uuid: "visit-sara", close } });
        await shown("A new ending");
        expect(called("visit")).toEqual([{ action: "visit", userId: "visit-sara" }]);
        document.querySelector<HTMLButtonElement>(".project")?.click();
        expect(fixture.pin).toHaveBeenCalledWith(expect.objectContaining({ artifactId: "quiz", version: 3 }));
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        expect(fixture.gallery).toHaveBeenCalledWith(undefined, "sara");
        expect(close).toHaveBeenCalled();
    });
    it("keeps a refused visit card empty and removes the previous person's pin", async () => {
        const visit = new MakerVisit({ target: document.body, props: { uuid: "sara", close: vi.fn() } });
        view = visit;
        await shown("A new ending");
        fixture.post.mockRejectedValueOnce({ status: 404 });
        visit.$set({ uuid: "omar" });
        await tick();
        await vi.waitFor(() => expect(called("visit")).toHaveLength(2));
        expect(document.body.textContent?.trim()).toBe("");
    });
    it("keeps guest routes closed to edits, strips extras and rejects client authority", () => {
        for (const action of ["create", "mine", "publish", "private", "replace", "add", "delete", "pin", "candidates"])
            expect(galleryRequest("collections", { action, id: "one" }, false)).toBeUndefined();
        expect(galleryRequest("collections", { action: "mine" }, false)).toBeUndefined();
        expect(galleryRequest("makers", { action: "disable" }, false)).toBeUndefined();
        expect(galleryRequest("makers", { action: "preview" }, false)).toBeUndefined();
        expect(
            galleryRequest("collections", { action: "mine", viewer: { person: { signedIn: true } } }, true)
        ).toBeUndefined();
        expect(galleryRequest("collections", { action: "constructor" }, true)).toBeUndefined();
        expect(
            galleryRequest("collections", { action: "replace", kind: "artifact", subjectId: "quiz", id: "one" }, true)
        ).toBeUndefined();
        const read = galleryRequest("makers", { action: "get", handle: "sara" }, false);
        expect(read?.output.parse({ maker: { ...maker, members: ["x"], userId: "hidden", presence: true } })).toEqual({
            maker,
        });
        const guest = galleryRequest("collections", { action: "get", id: "one" }, false);
        expect(guest?.output.safeParse({ collection: privateCollection }).success).toBe(false);
        expect(guest?.output.safeParse({ collection: curated }).success).toBe(true);
    });
    it("asks nothing per card when the list already carries this person's star", async () => {
        const read = galleryRequest("makers", { action: "get", handle: "sara" }, true);
        const sent = { maker: { ...maker, items: [{ ...page, starred: true }] } };
        const entry = (read?.output.parse(sent) as { maker: Maker }).maker.items[0];
        expect(entry.starred).toBe(true);
        expect(asCard(entry).starred).toBe(true);
        const card = new ListedCard({ target: document.body, props: { entry, onOpen: vi.fn() } });
        view = card;
        await tick();
        expect(fixture.post).not.toHaveBeenCalled();
    });
    it("keeps matching Arabic controls, including D13", () => {
        const ar = savedWords("ar-SA");
        expect(Object.keys(ar).sort()).toEqual(Object.keys(w).sort());
        for (const value of Object.values(ar)) expect(value).toMatch(/[\u0600-\u06ff]/);
    });
});

describe("Your page", () => {
    const states = () =>
        [...document.querySelectorAll('[data-testid="madeState"]')].map((node) => node.textContent?.trim());
    const menuOf = async (at: number) => {
        await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="madeMore"]')[at]).toBeDefined());
        document.querySelectorAll<HTMLButtonElement>('[data-testid="madeMore"]')[at].click();
        await tick();
    };
    const rows = () => [...document.querySelectorAll("dialog .rows button")].map((node) => node.textContent?.trim());

    it("says who can see each creation in the Share panel's words, and the line opens Share", async () => {
        mountYours();
        await shown(yours.bio);
        expect(states()).toEqual(["On Discover · Games", "Not listed", "Only you and Studio"]);
        expect(document.body.textContent).toContain(w.othersSee);
        expect(document.body.textContent).toContain("3 creations");
        document.querySelector<HTMLButtonElement>('[data-testid="madeState"]')?.click();
        expect(fixture.sharePanel).toHaveBeenCalledWith("Sky Harbor", "Sky Harbor");
    });
    it("opens a creation from its picture, and offers only what applies to it", async () => {
        mountYours();
        await shown(yours.bio);
        document.querySelector<HTMLButtonElement>('[data-testid="madeCard"] button.open')?.click();
        // Opened from Yours, not from a chat: nothing marks it as the chat's
        expect(fixture.pin).toHaveBeenCalledWith(
            expect.objectContaining({ artifactId: "Sky Harbor", version: 4 }),
            undefined
        );

        await menuOf(0);
        expect(rows()).toEqual([w.seeOnDiscover, "Change it with Scout", w.copy, w.pinTop]);
        await click(w.seeOnDiscover);
        expect(fixture.gallery).toHaveBeenCalledWith("Sky Harbor", undefined, true);
        await menuOf(1);
        expect(rows()).toEqual(["Change it with Scout", w.copy]);
    });
    it('marks a creation opened by "Change it with" a Brick as opened from a chat', async () => {
        mountYours();
        await shown(yours.bio);
        await menuOf(0);
        await click("Change it with Scout");

        expect(fixture.pin).toHaveBeenCalledWith(expect.objectContaining({ artifactId: "Sky Harbor" }), openedFromChat);
    });
    it("pins the listed version, unpins a pinned one, and reads the page again", async () => {
        mountYours();
        await shown(yours.bio);
        await menuOf(0);
        await click(w.pinTop);
        expect(fixture.savePin).toHaveBeenCalledWith(
            expect.objectContaining({ artifactId: "Sky Harbor", version: 3 }),
            "",
            "omar"
        );
        await vi.waitFor(() => expect(called("yours")).toHaveLength(2));

        const orbit = fixture.post.getMockImplementation();
        const pinned = { ...yours, items: [{ ...yours.items[0], pin: { version: 2, why: "" } }] };
        fixture.post.mockImplementation((path: string, body) =>
            body.action === "yours" ? { yours: pinned } : orbit?.(path, body)
        );
        await click("seeAllMade");
        await shown(w.youMade);
        await menuOf(0);
        await click(w.unpin);
        expect(fixture.savePin).toHaveBeenLastCalledWith(
            expect.objectContaining({ artifactId: "Sky Harbor", version: 2 }),
            null,
            "omar"
        );
    });
    it("drops what it read for one account when another tab signs in as somebody else", async () => {
        mountYours();
        await click("seeAllMade");
        await shown("Lantern Run");
        const orbit = fixture.post.getMockImplementation();
        // The same person's token renewed: nothing is read again, and the page stays
        fixture.token = "session:renewed";
        window.dispatchEvent(new Event("storage"));
        await tick();
        expect(lookup("savedBack")).toBeDefined();
        const theirs = { ...yours, bio: "Somebody else.", items: [creation("Their own")] };
        fixture.post.mockImplementation((path: string, body) =>
            body.action === "yours" ? { yours: theirs } : orbit?.(path, body)
        );
        fixture.token = "somebody-else";
        window.dispatchEvent(new Event("storage"));
        await shown(theirs.bio);
        expect(document.body.textContent).not.toContain("Lantern Run");
        expect(lookup("savedBack")).toBeUndefined();
    });
    it("lists everything with a search by title, and goes back to your page", async () => {
        mountYours();
        await click("seeAllMade");
        await vi.waitFor(() => expect(called("yours").at(-1)).toEqual({ action: "yours" }));
        await input(0, "  lantern ");
        await vi.waitFor(() => expect(called("yours").at(-1)).toEqual({ action: "yours", q: "lantern" }), {
            timeout: 2000,
        });
        await click("madeMoreRows");
        await vi.waitFor(() => expect(called("yours").at(-1)).toEqual({ action: "yours", q: "lantern", offset: 3 }));
        await click("savedBack");
        await shown(yours.bio);
    });
    it("holds Share until something is public, and says when your name is off", async () => {
        const orbit = fixture.post.getMockImplementation();
        const fresh = { ...yours, bio: "", open: false, nameOff: true, items: [], total: 0, next: null };
        fixture.post.mockImplementation((path: string, body) =>
            body.action === "yours" ? { yours: fresh } : orbit?.(path, body)
        );
        mountYours();
        await shown(w.holdShare);
        expect(document.body.textContent).toContain(w.nameOff);
        expect(document.body.textContent).toContain(w.aboutYou);
        expect(document.body.textContent).toContain(w.nothingMade);
        expect(document.body.textContent).toContain("Make something with Scout");
        expect(lookup("sharePage")).toBeUndefined();
    });
    it("gives a guest one sentence and Sign in, and asks nothing about them", async () => {
        fixture.signedIn = false;
        mountYours();
        await shown(w.signInPage);
        await click(w.signInAction);
        expect(fixture.signIn).toHaveBeenCalled();
        expect(called("yours")).toEqual([]);
    });
    it("shows a visitor the Bricks and work of the person, with no state line and nothing to manage", async () => {
        const orbit = fixture.post.getMockImplementation();
        fixture.post.mockImplementation((path: string, body) =>
            body.action === "get"
                ? { maker: { ...maker, bricks: [{ id: "scout", name: "Scout", line: "Plans trips" }] } }
                : orbit?.(path, body)
        );
        mount();
        await click("discoverMakerName");
        await shown("Plans trips");
        expect(document.body.textContent).toContain("Sara’s Bricks");
        expect(document.body.textContent).toContain("What Sara made");
        expect(document.querySelector('[data-testid="madeState"]')).toBeNull();
        expect(document.querySelector('[data-testid="madeMore"]')).toBeNull();
        expect(lookup("editMyPage")).toBeUndefined();
    });
});
