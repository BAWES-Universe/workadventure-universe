import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import { galleryRequest, type ShowcaseEntry, type ShowcaseView } from "../../../../common/SavedGallery";
import Discover from "../Discover.svelte";
import { roomShowcase } from "./state";

const fixture = vi.hoisted(() => ({
    post: vi.fn(),
    open: vi.fn(),
    signIn: vi.fn(),
    signedIn: true,
    roomUrl: "https://play.example/@/oasis/world/lobby",
}));
vi.mock("../../../../i18n/i18n-svelte", () => ({ locale: writable("en-US") }));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { isLogged: () => fixture.signedIn, getAuthToken: () => "session" },
}));
vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: { tryGetCurrentGameScene: () => ({ roomUrl: fixture.roomUrl }) },
}));
vi.mock("../../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.example/" }));
vi.mock("../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://game.example/" }));
vi.mock("../target", () => ({ openCard: fixture.open, signIn: fixture.signIn }));
vi.mock("../../DailyPublishing/calendar", () => ({ openProject: vi.fn() }));
vi.mock("../../DailyPublishing/api", () => ({ loadProfile: vi.fn() }));

function entry(entryId: string, title: string, mine = false): ShowcaseEntry {
    return {
        entryId,
        mine,
        kind: "artifact",
        subjectId: entryId,
        title,
        version: 1,
        listingId: "listed-" + entryId,
        epoch: 1,
        makerName: "Sara",
        makerHandle: "sara",
        brickName: null,
        artifactKind: "app",
        reviewReplacement: false,
        unavailable: false,
    };
}
const maze = entry("maze", "Moon Maze");
const kitchen = entry("kitchen", "Pixel Kitchen");
const showing: ShowcaseView = {
    universeId: "oasis",
    universeName: "Oasis",
    open: true,
    organiser: false,
    intro: "Games from our community.",
    entries: [maze, entry("catch", "Color Catch", true)],
    collections: [{ id: "weekend", title: "Weekend Hackathon", intro: "", entryIds: ["maze"] }],
    mine: [],
    offered: [],
};
const organiser: ShowcaseView = {
    ...showing,
    organiser: true,
    offered: [{ entryId: "kitchen", collectionId: "weekend", state: "waiting", item: kitchen }],
};

let showcase: ShowcaseView | null;
// Another universe's, asked for by its id
const harbor: ShowcaseView = {
    ...showing,
    universeId: "harbor",
    universeName: "Harbor",
    intro: "Made by the water.",
    entries: [entry("tide", "Tide Table")],
    collections: [],
};
let gallery: Discover | undefined;

const lookup = (name: string) =>
    Array.from(document.querySelectorAll("button")).find(
        (node) =>
            node.dataset.testid === name ||
            node.getAttribute("aria-label") === name ||
            node.textContent?.trim() === name
    );
async function click(name: string) {
    await vi.waitFor(() => expect(lookup(name), name).toBeDefined(), { interval: 5, timeout: 1000 });
    lookup(name)?.click();
    await tick();
}
const shown = (text: string) =>
    vi.waitFor(() => expect(document.body.textContent).toContain(text), { interval: 5, timeout: 1000 });
const called = (action: string) =>
    fixture.post.mock.calls
        .filter(([path, body]) => path === "showcases" && body.action === action)
        .map(([, body]) => body);
function mount() {
    gallery = new Discover({ target: document.body, props: { visible: true } });
}

beforeEach(async () => {
    await import("../../ArtifactApi");
    vi.resetAllMocks();
    fixture.signedIn = true;
    showcase = showing;
    roomShowcase.set(undefined);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (typeof init.body !== "string") throw new Error("Expected JSON");
        const result = await fixture.post(url.split("/artifacts/")[1], JSON.parse(init.body));
        return { ok: true, json: () => Promise.resolve(result) };
    });
    fixture.post.mockImplementation((path: string, body) => {
        if (path === "discover/shelves") return { shelves: [{ id: "new", label: { en: "New", ar: "جديد" } }] };
        if (path === "discover/page") return { items: [], next: null };
        if (path === "discover/starred") return { items: [], next: null };
        if (path === "collections") return { collections: [] };
        if (path !== "showcases") throw new Error("Unknown route " + path);
        // What goes out and what comes back are the shapes the game's server accepts
        const request = galleryRequest("showcases", body, fixture.signedIn);
        if (!request) throw new Error("The game would refuse " + body.action);
        const answer =
            body.action === "candidates"
                ? { items: [kitchen], total: 1 }
                : { showcase: body.universeId === "harbor" ? harbor : showcase ?? null };
        return request.output.parse(answer);
    });
});
afterEach(() => {
    gallery?.$destroy();
    gallery = undefined;
    document.body.innerHTML = "";
    sessionStorage.clear();
    vi.unstubAllGlobals();
});

describe("a universe's Showcase in Discover", () => {
    it("is the first row of the home feed, and See all opens its page and back returns", async () => {
        mount();
        await shown("Oasis Showcase");
        expect(document.body.textContent).toContain("Picked by Oasis");
        expect(called("get")[0]).toMatchObject({ roomUrl: fixture.roomUrl });
        await click("showcaseAll");
        await shown("Games from our community.");
        expect(document.body.textContent).toContain("Weekend Hackathon");
        expect(document.querySelector('[data-testid="discoverSearch"]')).toBeNull();
        // Visitors have no organiser menu
        expect(lookup("showcaseMore")).toBeUndefined();
        await click("showcaseBack");
        expect(document.querySelector('[data-testid="discoverSearch"]')).not.toBeNull();
    });

    it("shows visitors nothing when there is nothing in it, and organisers how to start", async () => {
        showcase = { ...showing, entries: [], collections: [] };
        mount();
        await vi.waitFor(() => expect(get(roomShowcase)).toBeTruthy());
        await tick();
        expect(document.body.textContent).not.toContain("Oasis Showcase");
        gallery?.$destroy();
        document.body.innerHTML = "";
        showcase = { ...showing, open: false, organiser: true, entries: [], collections: [] };
        mount();
        await click("showcaseStart");
        await vi.waitFor(() => expect(called("open")).toEqual([{ action: "open", universeId: "oasis" }]));
    });

    it("lets an organiser add or turn down what is offered", async () => {
        showcase = organiser;
        mount();
        await click("showcaseAll");
        await shown("Offered to you · 1");
        expect(document.body.textContent).toContain("By Sara · for Weekend Hackathon");
        await click("showcaseAdd");
        await vi.waitFor(() =>
            expect(called("answer")).toEqual([
                { action: "answer", universeId: "oasis", entryId: "kitchen", collectionId: "weekend", add: true },
            ])
        );
        await vi.waitFor(() => expect(lookup("showcaseNo")?.disabled).toBe(false));
        await click("showcaseNo");
        await vi.waitFor(() => expect(called("answer")[1]).toMatchObject({ add: false }));
    });

    it("offers a person's own work to the collection that is open", async () => {
        mount();
        await click("showcaseAll");
        await click("showcaseGroup");
        await click("showcaseOffer");
        await shown("To Weekend Hackathon");
        await click("showcaseSend");
        await vi.waitFor(() =>
            expect(called("offer")).toEqual([
                {
                    action: "offer",
                    universeId: "oasis",
                    kind: "artifact",
                    subjectId: "kitchen",
                    collectionId: "weekend",
                },
            ])
        );
    });

    it("lets a maker take back what is waiting, and take out their own work and nobody else's", async () => {
        showcase = {
            ...showing,
            mine: [{ entryId: "kitchen", collectionId: "gone", state: "waiting", item: { ...kitchen, mine: true } }],
        };
        mount();
        await click("showcaseAll");
        await shown("Waiting for Oasis to add it");
        await click("showcaseTakeBack");
        await vi.waitFor(() =>
            expect(called("takeBack")).toEqual([{ action: "takeBack", universeId: "oasis", entryId: "kitchen" }])
        );
        const menus = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="discoverMenu"]'));
        expect(menus).toHaveLength(2);
        menus[0].click();
        await tick();
        expect(lookup("showcaseTakeOut")).toBeUndefined();
        menus[1].click();
        await tick();
        await click("showcaseTakeOut");
        await vi.waitFor(() =>
            expect(called("takeOut")).toEqual([{ action: "takeOut", universeId: "oasis", entryId: "catch" }])
        );
    });

    it("keeps a work that left Discover out of the tiles and lets whoever was sent it take it out", async () => {
        const left = { ...entry("left", ""), unavailable: true };
        showcase = {
            ...organiser,
            entries: [...showing.entries, left],
            offered: [{ entryId: "asked", collectionId: null, state: "waiting", item: { ...left, entryId: "asked" } }],
        };
        mount();
        await click("showcaseAll");
        await shown("This work is no longer available.");
        expect(document.querySelectorAll('[data-testid="discoverMenu"]')).toHaveLength(2);
        expect(document.body.textContent).toContain("2 items");
        expect(lookup("showcaseNo")).toBeDefined();
        expect(lookup("showcaseAdd")).toBeUndefined();
        await click("showcaseLeftOut");
        await vi.waitFor(() =>
            expect(called("takeOut")).toEqual([{ action: "takeOut", universeId: "oasis", entryId: "left" }])
        );
    });

    it("asks a guest to sign in before offering, and remembers where they were", async () => {
        fixture.signedIn = false;
        mount();
        await click("showcaseAll");
        await click("showcaseOffer");
        await click("showcaseSignIn");
        expect(fixture.signIn).toHaveBeenCalled();
        expect(sessionStorage.getItem("showcase:offerAfterSignIn")).toContain("oasis");
        expect(called("candidates")).toEqual([]);
    });

    it("gives no link to a collection whose words never passed the check", async () => {
        showcase = {
            ...organiser,
            collections: [{ ...showing.collections[0], state: "checking" }],
        };
        mount();
        await click("showcaseAll");
        expect(lookup("showcaseShare")).toBeDefined();
        await click("showcaseGroup");
        await shown("Only admins see this");
        expect(lookup("showcaseShare")).toBeUndefined();
    });

    it("saves only the collection it was editing, even when that was deleted meanwhile", async () => {
        showcase = organiser;
        mount();
        await click("showcaseAll");
        await click("showcaseGroup");
        await click("showcaseMore");
        await click("showcaseEdit");
        await click("editRemove");
        // Another organiser deletes the collection, and this one leaves the window and comes back
        showcase = { ...organiser, collections: [] };
        const reads = called("get").length;
        gallery?.$set({ visible: false });
        await tick();
        gallery?.$set({ visible: true });
        await vi.waitFor(() => expect(called("get").length).toBeGreaterThan(reads));
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        await click("showcaseEditDone");
        await vi.waitFor(() =>
            expect(called("saveCollection")).toEqual([
                expect.objectContaining({ collectionId: "weekend", removed: ["maze"], entries: [] }),
            ])
        );
        expect(called("save")).toEqual([]);
    });

    it("reads another universe's Showcase when it is opened over this one", async () => {
        mount();
        await click("showcaseAll");
        await shown("Games from our community.");
        gallery?.$set({ focus: { showcase: { universeId: "harbor" } } });
        await shown("Made by the water.");
        expect(called("get")).toContainEqual({ action: "get", universeId: "harbor" });
        expect(document.body.textContent).not.toContain("Games from our community.");
    });

    it("opens straight on the offer from a Showcase web page", async () => {
        mount();
        gallery?.$set({ focus: { showcase: { universeId: "oasis", offer: true } } });
        await shown("To Oasis Showcase");
        expect(called("candidates")).toHaveLength(1);
    });
});
