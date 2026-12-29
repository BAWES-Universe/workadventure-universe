import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { galleryRequest } from "../../../../common/SavedGallery";
import { savedWords } from "../../../../i18n/savedGallery";
import Discover from "../Discover.svelte";
import OpenActions from "../OpenActions.svelte";
import { starChanged } from "../model";
import SavedTabs from "./SavedTabs.svelte";
import MakerVisit from "./MakerVisit.svelte";
import ListedCard from "./ListedCard.svelte";
import { requestedMaker } from "./navigation";
import {
    asCard,
    copyPublicAddress,
    itemCount,
    listCollections,
    move,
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
    signedIn: true,
    token: "session",
}));
vi.mock("../../../../i18n/i18n-svelte", () => ({ locale: writable("en-US") }));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { isLogged: () => fixture.signedIn, getAuthToken: () => fixture.token },
}));
vi.mock("../../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.example/" }));
vi.mock("../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://game.example/" }));
vi.mock("../target", () => ({ openCard: fixture.open, signIn: fixture.signIn }));
vi.mock("../open", () => ({ openDiscover: fixture.gallery }));
vi.mock("../../DailyPublishing/calendar", () => ({ openProject: fixture.pin }));
vi.mock("../../DailyPublishing/api", () => ({ loadProfile: vi.fn() }));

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
    brickName: "Scout",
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
let settings: { name: string; handle: string; bio: string; enabled: boolean } | null;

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
function called(action: string) {
    return fixture.post.mock.calls.filter(([, body]) => body.action === action).map(([, body]) => body);
}

beforeEach(async () => {
    await import("../../ArtifactApi");
    vi.resetAllMocks();
    fixture.token = "session";
    fixture.signedIn = true;
    current = { ...privateCollection };
    for (const action of Object.keys(refusals)) delete refusals[action];
    settings = null;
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
            if (body.action === "me") return { profile: settings };
            if (body.action === "save") {
                settings = { name: body.name, handle: body.handle, bio: body.bio, enabled: body.enabled };
                return { profile: settings };
            }
            if (body.action === "disable" && settings) return { profile: { ...settings, enabled: false } };
            return { maker };
        }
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
            case "reorder":
                current = { ...current, entries: [...current.entries].reverse() };
                break;
            case "publish":
            case "replace":
                current = { ...current, state: "checking" };
                break;
            case "private":
                current = { ...current, state: "private" };
                break;
            case "rename":
                current = { ...current, title: body.title, intro: body.intro };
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
    it("opens the team row read-only and checks the version before sharing the address", async () => {
        mount();
        await shown(curated.title);
        expect(lookup("myCollections")).toBeUndefined();
        expect(lookup("myMakerPage")).toBeUndefined();
        expect(called("mine")).toHaveLength(0);
        await click("curatedCollection");
        await shown(w.byTeam);
        expect(document.body.textContent).not.toContain(w.curator);
        expect(lookup(w.delete)).toBeUndefined();
        expect(lookup(w.edit)).toBeUndefined();
        await click(page.title);
        expect(fixture.open).toHaveBeenCalledWith(expect.objectContaining({ listingId: page.listingId, version: 3 }));
        await click(w.copy);
        await shown(w.copied);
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
        mount();
        await click("curatedCollection");
        await shown(w.byTeam);
        const asked = called("get").length;
        required(w.copy).click();
        expect(write).toHaveBeenCalledOnce();
        expect(called("get")).toHaveLength(asked);
        await shown(w.copied);
        const reader = new FileReader();
        reader.readAsText(await written[0]);
        await vi.waitFor(() => expect(reader.result).toBe("https://orbit.example/collections/arcade"));
        expect(fixture.share).not.toHaveBeenCalled();
        expect(lookup(w.copy)).toBeUndefined();
        expect(document.querySelector('[data-testid="savedAddress"]')).toBeNull();
    });
    it("shows the address to copy by hand when the browser refuses", async () => {
        fixture.share.mockRejectedValue(new DOMException("Refused", "NotAllowedError"));
        mount();
        await click("curatedCollection");
        await click(w.copy);
        await shown(w.copyFailed);
        expect(document.querySelector('[data-testid="savedAddress"]')?.textContent).toBe(
            "https://orbit.example/collections/arcade"
        );
        expect(document.body.textContent).not.toContain(w.failed);
        expect(required(w.copy).disabled).toBe(false);
    });
    it("shows no address when the collection is not public any more", async () => {
        mount();
        await click("curatedCollection");
        await shown(w.byTeam);
        refusals.get = "refused";
        await click(w.copy);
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
        await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector(".saved-gallery")));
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
    it("keeps the keyboard on the item that was moved, and near one that was removed", async () => {
        mountYours();
        await click("myCollections");
        await shown("Game night");
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await shown(template.title);
        const row = (title: string) => {
            const found = Array.from(document.querySelectorAll("article.box")).find((node) =>
                node.textContent?.includes(title)
            );
            if (!found) throw new Error("Missing row " + title);
            return found;
        };
        const button = (title: string, index: number) =>
            row(title).querySelectorAll<HTMLButtonElement>(".buttons button")[index];
        const [up, down, remove] = [0, 1, 2];
        button(page.title, down).focus();
        button(page.title, down).click();
        // It is the last one now, so Down is off and Up is next to it
        await vi.waitFor(() => expect(button(page.title, down).disabled).toBe(true));
        await vi.waitFor(() => expect(document.activeElement).toBe(button(page.title, up)));
        button(page.title, remove).focus();
        button(page.title, remove).click();
        await vi.waitFor(() => expect(document.querySelectorAll("article.box")).toHaveLength(1));
        await vi.waitFor(() => expect(document.activeElement).toBe(button(template.title, remove)));
        button(template.title, remove).click();
        await vi.waitFor(() => expect(document.querySelectorAll("article.box")).toHaveLength(0));
        await vi.waitFor(() => expect(document.activeElement?.contains(required(w.delete))).toBe(true));
        expect(document.activeElement).not.toBe(document.body);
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
    it("renames and deletes a personal collection only on confirmation", async () => {
        mountYours();
        await click("myCollections");
        await shown(current.title);
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await click(w.edit);
        await input(0, "New name");
        await click(w.save);
        await shown("New name");
        expect(called("rename")).toEqual([{ action: "rename", id: "one", title: "New name", intro: current.intro }]);
        await click(w.delete);
        expect(called("delete")).toHaveLength(0);
        await click(w.cancel);
        await click(w.delete);
        await click(w.delete);
        await vi.waitFor(() => expect(called("delete")).toEqual([{ action: "delete", id: "one" }]));
    });
    it("reorders with both identities, removes and waits for the check before offering share", async () => {
        mountYours();
        await click("myCollections");
        await shown(current.title);
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await click(w.down);
        await vi.waitFor(() =>
            expect(called("reorder")[0]?.order).toEqual([
                { kind: "brick_template", subjectId: "music" },
                { kind: "artifact", subjectId: "quiz" },
            ])
        );
        await click(w.remove);
        await vi.waitFor(() => expect(called("remove")[0]?.subjectId).toBe("music"));
        await click(w.publish);
        await shown(w.checking);
        expect(lookup(w.copy)).toBeUndefined();
        await click(w.hide);
        await shown(w.publish);
        expect(called("private")).toEqual([{ action: "private", id: "one" }]);
    });
    it("exposes D13 review only to the owner and accepts only the version actually opened", async () => {
        current = { ...current, state: "public", entries: [{ ...page, reviewReplacement: true }] };
        const gallery = mountYours();
        await click("myCollections");
        await shown(w.replacement);
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await click(w.replacement);
        expect(document.body.textContent).toContain(w.curator);
        expect(document.body.textContent).toContain(w.newVersion);
        expect(fixture.open).toHaveBeenCalledWith(expect.objectContaining({ version: 3, subjectId: "quiz" }));
        expect(called("replace")).toHaveLength(0);
        gallery.$set({ visible: false });
        await tick();
        gallery.$set({ visible: true });
        await click(w.accept);
        await shown(w.checking);
        expect(called("replace")).toEqual([
            {
                action: "replace",
                id: "one",
                kind: "artifact",
                subjectId: "quiz",
                version: 3,
                listingId: "listed-page",
                epoch: 1,
            },
        ]);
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
        mountYours();
        await click("myCollections");
        await shown(w.replacement);
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await click(w.replacement);
        await click(w.accept);
        await vi.waitFor(() => expect(lookup(w.accept)).toBeUndefined());
        expect(orbit).toHaveBeenCalledWith(expect.objectContaining({ listingId: "listed-again", epoch: 7 }));
        expect(document.body.textContent).not.toContain(w.publicRule);
    });
    it("asks for a new review when the page changed between the review and Use this version", async () => {
        current = { ...current, state: "public", entries: [{ ...page, reviewReplacement: true }] };
        mountYours();
        await click("myCollections");
        await shown(w.replacement);
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await click(w.replacement);
        await shown(w.accept);
        refusals.replace = "changed";
        await click(w.accept);
        await shown(w.reviewAgain);
        // The same version under a new listing is still a new review
        expect(lookup(w.accept)).toBeUndefined();
        expect(required(w.replacement).disabled).toBe(false);
        expect(document.body.textContent).not.toContain(w.publicRule);
        expect(document.body.textContent).not.toContain(w.changed);
        expect(called("replace")).toHaveLength(1);
    });
    it.each([
        ["not_listed", w.publicRule],
        ["changed", w.changed],
        ["refused", w.notSaved],
    ])("says why publishing was refused (%s)", async (code, words) => {
        current = { ...current, entries: [{ ...page, version: 2, newerVersion: 3 }] };
        refusals.publish = code;
        mountYours();
        await click("myCollections");
        await shown("Game night");
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await shown(w.versions.replace("{saved}", "2").replace("{newer}", "3"));
        await click(w.publish);
        await shown(words);
    });
    it("says a maker without a public name in the person's own words", async () => {
        current = {
            ...current,
            entries: [{ ...page, makerName: "Sent by Orbit", makerHandle: null, brickName: null }],
        };
        mountYours();
        await click("myCollections");
        await shown("Game night");
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await shown("A Universe member");
        expect(document.body.textContent).not.toContain("Sent by Orbit");
    });
    it("shows the saved and newer versions the right way round", async () => {
        current = { ...current, entries: [{ ...page, version: 5, savedVersion: 4 }, template] };
        mountYours();
        await click("myCollections");
        await shown("Game night");
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await shown(w.versions.replace("{saved}", "4").replace("{newer}", "5"));
        expect(document.querySelectorAll(".versions")).toHaveLength(1);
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
    it.each([
        ["version", { version: 4 }],
        ["listing", { listingId: "listed-again" }],
        ["epoch", { epoch: 2 }],
    ])("a second replacement needs a fresh review (%s), and access loss hides acceptance", async (_, second) => {
        current = { ...current, state: "public", entries: [{ ...page, reviewReplacement: true }] };
        const gallery = mountYours();
        await click("myCollections");
        await shown(w.replacement);
        document.querySelector<HTMLButtonElement>("button.row")?.click();
        await click(w.replacement);
        await shown(w.accept);
        gallery.$set({ visible: false });
        await tick();
        current = { ...current, entries: [{ ...page, reviewReplacement: true, ...second }] };
        gallery.$set({ visible: true });
        await shown(w.replacement);
        expect(lookup(w.accept)).toBeUndefined();
        gallery.$set({ visible: false });
        await tick();
        current = { ...current, entries: [{ ...page, title: "", reviewReplacement: true, unavailable: true }] };
        gallery.$set({ visible: true });
        await shown(w.unavailable);
        expect(required(w.replacement).disabled).toBe(true);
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
    it("allows overlapping subject IDs of different kinds and never moves outside the list", async () => {
        expect(move(current, 0, -1)).toBeUndefined();
        expect(move(current, 1, 1)).toBeUndefined();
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
        expect(document.querySelector("a")?.href).toBe("https://orbit.example/makers/sara");
        expect(document.querySelectorAll('[data-testid="publicMaker"] [data-testid="discoverCard"]')).toHaveLength(1);
        document.querySelector<HTMLButtonElement>("button.pin")?.click();
        expect(fixture.pin).toHaveBeenCalledWith(expect.objectContaining({ artifactId: "quiz", version: 3 }));
        expect(document.body.textContent).toContain(template.title);
        expect(document.body.textContent).toContain(curated.title);
        expect(document.querySelector('[data-testid="discoverSearch"]')).toBeNull();
        await click("savedBack");
        expect(document.querySelector('[data-testid="discoverSearch"]')).toBeTruthy();
    });
    it("saves privately, previews the visitor response, opts in explicitly and opts out", async () => {
        mountYours();
        await click("myMakerPage");
        await shown(w.handle);
        await input(0, "sara");
        await input(1, "Sara");
        await input(2, maker.bio);
        await click(w.save);
        await vi.waitFor(() => expect(required(w.preview).disabled).toBe(false));
        expect(called("save")[0]).toEqual({
            action: "save",
            handle: "sara",
            name: "Sara",
            bio: maker.bio,
            enabled: false,
        });
        await click(w.preview);
        await shown(maker.bio);
        expect(called("preview")).toEqual([{ action: "preview" }]);
        expect(lookup(w.sharePage)).toBeUndefined();
        expect(document.querySelector("a")).toBeNull();
        await click("savedBack");
        await click(w.optIn);
        await shown(w.optOut);
        expect(called("save")[1]?.enabled).toBe(true);
        await click(w.optOut);
        await shown(w.optIn);
        expect(called("disable")).toHaveLength(1);
    });
    it("lets the browser check a handle by the rule that is shown", async () => {
        mountYours();
        await click("myMakerPage");
        await shown(w.handleRule);
        const field = document.querySelector("input");
        const accepted = (value: string) => {
            if (!field) throw new Error("Missing handle");
            field.value = value;
            return field.checkValidity();
        };
        // Spaces around it are taken off when it is saved
        expect(["sara", "Sara-2", "a-b-c", " sara "].map(accepted)).toEqual([true, true, true, true]);
        expect(["sara_2", "-sara", "sara-", "a--b", "sara k", "سارة"].map(accepted)).toEqual(Array(6).fill(false));
        // A browser reads the pattern in this mode, and ignores the whole check when it is not valid in it
        expect(() => new RegExp(field?.pattern ?? "(", "v")).not.toThrow();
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
    it("says on the opt-in what the page adds to the visit card", async () => {
        mountYours();
        await click("myMakerPage");
        await shown(w.optInVisitNote);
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
    it("keeps matching Arabic controls, including D13 and opt-out", () => {
        const ar = savedWords("ar-SA");
        expect(Object.keys(ar).sort()).toEqual(Object.keys(w).sort());
        for (const value of Object.values(ar)) expect(value).toMatch(/[\u0600-\u06ff]/);
    });
});
