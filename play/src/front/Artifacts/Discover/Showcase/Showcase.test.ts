import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import { galleryRequest, type ShowcaseEntry, type ShowcaseView } from "../../../../common/SavedGallery";
import Discover from "../Discover.svelte";
import LeftBehind from "./LeftBehind.svelte";
import { roomShowcase } from "./state";

const fixture = vi.hoisted(() => ({
    post: vi.fn(),
    open: vi.fn(),
    signIn: vi.fn(),
    openWork: vi.fn(() => Promise.resolve()),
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
vi.mock("./openWork", () => ({ openShowcaseWork: fixture.openWork }));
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
                    audience: "anyone",
                    version: 1,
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

const member = (entryId: string, title: string, mine = false): ShowcaseEntry => ({
    ...entry(entryId, title, mine),
    listingId: null,
    epoch: null,
    makerHandle: null,
    membersOnly: true,
});
const team: ShowcaseView = {
    ...showing,
    universeName: "Falcon Team",
    membersOnly: true,
    entries: [member("maze", "Moon Maze"), { ...member("catch", "Color Catch", true), newerVersion: 2 }],
    collections: [
        { id: "night", audience: "members", title: "Demo Night", intro: "", entryIds: ["maze"] },
        { id: "games", audience: "anyone", title: "Our open games", intro: "", entryIds: [] },
    ],
};

describe("a Showcase for members", () => {
    beforeEach(() => {
        showcase = team;
    });

    it("says only members see it, and opens a member's work through the Showcase", async () => {
        mount();
        await shown("Only members can see this");
        expect(document.body.textContent).not.toContain("Picked by");
        // Nothing to do from the home row with what only members open
        const menus = () => document.querySelectorAll<HTMLButtonElement>('[data-testid="discoverMenu"]');
        expect(menus()).toHaveLength(0);
        document.querySelector<HTMLButtonElement>('[data-testid="discoverOpen"]')?.click();
        await vi.waitFor(() => expect(fixture.openWork).toHaveBeenCalled());
        expect(fixture.openWork.mock.calls[0].slice(0, 3)).toEqual(["oasis", "Falcon Team", team.entries[0]]);
        expect(fixture.open).not.toHaveBeenCalled();
        await click("showcaseAll");
        await shown("1 item\u00a0· Only members");
        await shown("0 items\u00a0· Anyone");
        // Another member's work has no menu; your own has one
        expect(menus()).toHaveLength(1);
        menus()[0].click();
        await tick();
        expect(lookup("discoverStar")).toBeUndefined();
        expect(lookup("discoverReport")).toBeUndefined();
        await click("showcaseUpdate");
        await vi.waitFor(() =>
            expect(called("update")).toEqual([{ action: "update", universeId: "oasis", entryId: "catch" }])
        );
    });

    it("says what each choice is, and offers it as the sheet showed it", async () => {
        const listed = { ...member("kitchen", "Pixel Kitchen", true), onDiscover: true };
        const private_ = { ...member("star", "Star Catcher", true), onDiscover: false, justYou: true };
        const answer = fixture.post.getMockImplementation();
        fixture.post.mockImplementation((path: string, body) =>
            body?.action === "candidates" ? { items: [listed, private_], total: 2 } : answer?.(path, body)
        );
        mount();
        await click("showcaseAll");
        await click("showcaseOffer");
        await shown("Just you");
        expect(document.body.textContent).toContain("On Discover");
        expect(document.body.textContent).toContain("only Falcon Team’s members can see it");
        const choices = document.querySelectorAll<HTMLButtonElement>('[data-testid="showcaseChoice"]');
        choices[1].click();
        await tick();
        await click("showcaseSend");
        await vi.waitFor(() =>
            expect(called("offer")).toEqual([
                {
                    action: "offer",
                    universeId: "oasis",
                    kind: "artifact",
                    subjectId: "star",
                    audience: "members",
                    version: 1,
                },
            ])
        );
    });

    it("reads who would see it again when an offer is refused because that changed", async () => {
        const answer = fixture.post.getMockImplementation();
        let refused = false;
        fixture.post.mockImplementation((path: string, body) => {
            const result = answer?.(path, body);
            if (body?.action !== "offer" || refused) return result;
            refused = true;
            // The universe turned public while the sheet was open
            showcase = showing;
            return result;
        });
        const send = globalThis.fetch;
        let fail = true;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            const result = await send(url, init);
            if (!fail || typeof init.body !== "string" || !init.body.includes('"offer"')) return result;
            fail = false;
            return { ok: false, status: 409, json: () => Promise.resolve({ error: "changed" }) };
        });
        mount();
        await click("showcaseAll");
        await click("showcaseOffer");
        await shown("only Falcon Team’s members can see it");
        await click("showcaseSend");
        await vi.waitFor(() => expect(called("get").length).toBeGreaterThan(1));
        await vi.waitFor(() => expect(lookup("showcaseSend")?.disabled).toBe(false));
        await click("showcaseSend");
        await vi.waitFor(() => expect(called("offer")[1]).toMatchObject({ audience: "anyone" }));
    });

    it("says a work could not be opened, not that something was not saved", async () => {
        fixture.openWork.mockRejectedValueOnce(new Error("offline"));
        mount();
        await shown("Only members can see this");
        const open = () => document.querySelector<HTMLButtonElement>('[data-testid="discoverOpen"]')?.click();
        open();
        await shown("Couldn’t reach Discover.");
        fixture.openWork.mockResolvedValueOnce(undefined);
        open();
        await vi.waitFor(() => expect(document.body.textContent).not.toContain("Couldn’t reach Discover."));
    });

    it("asks who a new collection is for, members unless said otherwise", async () => {
        showcase = { ...team, organiser: true };
        mount();
        await click("showcaseAll");
        await click("showcaseMore");
        await click("showcaseNewCollection");
        await shown("Who can see it?");
        expect(document.body.textContent).toContain("Has its own link. Falcon Team’s name isn’t shown");
        const radios = document.querySelectorAll<HTMLInputElement>('input[name="audience"]');
        expect(radios[0].checked).toBe(true);
        radios[1].click();
        const name = document.querySelector<HTMLInputElement>("form input[required]");
        if (!name) throw new Error("No name field");
        name.value = "Open games";
        name.dispatchEvent(new Event("input"));
        await tick();
        await click("showcaseCreate");
        await vi.waitFor(() =>
            expect(called("createCollection")[0]).toMatchObject({ title: "Open games", audience: "anyone" })
        );
    });

    it("shares a members page as a link into the game, never a public address", async () => {
        const copied = vi.fn(() => Promise.resolve());
        vi.stubGlobal("navigator", { clipboard: { writeText: copied }, userAgent: "" });
        mount();
        await click("showcaseAll");
        await click("showcaseShare");
        await shown("Only members can open this link");
        await vi.waitFor(() =>
            expect(document.querySelector('[data-testid="savedAddress"]')?.textContent).toContain(
                "#discover=1&showcase=oasis&view=1"
            )
        );
        expect(document.body.textContent).not.toContain("orbit.example");
    });

    it("tells a guest with a members link to sign in, and brings them back to the page", async () => {
        fixture.signedIn = false;
        showcase = null;
        mount();
        gallery?.$set({ focus: { showcase: { universeId: "oasis", offer: false } } });
        await click("showcaseSignInToSee");
        expect(fixture.signIn).toHaveBeenCalled();
        expect(sessionStorage.getItem("showcase:offerAfterSignIn")).toContain('"offer":false');
    });

    it("lists the work a person left behind, and takes it out", async () => {
        const answer = fixture.post.getMockImplementation();
        fixture.post.mockImplementation((path: string, body) =>
            body?.action === "left"
                ? {
                      left: [
                          {
                              universeId: "falcon",
                              universeName: "Falcon Team",
                              entryId: "e1",
                              kind: "artifact",
                              title: "Star Catcher",
                              artifactKind: "app",
                          },
                      ],
                  }
                : answer?.(path, body)
        );
        const left = new LeftBehind({ target: document.body, props: { visible: true } });
        await shown("Your work in Showcases you left");
        expect(document.body.textContent).toContain("Falcon Team Showcase");
        await click("showcaseLeftTakeOut");
        await vi.waitFor(() =>
            expect(called("takeOut")).toEqual([{ action: "takeOut", universeId: "falcon", entryId: "e1" }])
        );
        await vi.waitFor(() => expect(document.body.textContent).not.toContain("Star Catcher"));
        left.$destroy();
    });
});
