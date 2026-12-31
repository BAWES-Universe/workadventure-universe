import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import { ShowcaseWorkCoWebsite } from "../../../WebRtc/CoWebsite/ShowcaseWorkCoWebsite";
import Panel from "../../../Components/Cowebsites/ShowcaseWorkCowebsiteComponent.svelte";
import { openShowcaseWork } from "./openWork";
import type { ShowcaseEntry } from "./api";

const fixture = vi.hoisted(() => ({
    openEntry: vi.fn(),
    getShowcase: vi.fn(),
    template: vi.fn(),
    sites: [] as unknown[],
}));
vi.mock("../../../../i18n/i18n-svelte", () => {
    const words = {
        chat: {
            artifacts: {
                frameTitle: () => "frame",
                by: () => "by",
                cantReach: () => "Can’t reach it",
                tryAgain: () => "Try again",
            },
        },
    };
    return { default: writable(words), locale: writable("en-US") };
});
vi.mock("./api", () => ({ openShowcaseEntry: fixture.openEntry, getShowcase: fixture.getShowcase }));
// What draws the row, the badge and the work itself is its own affair, tested where it lives
vi.mock("../../../Components/EmbedScreens/OpenHereRow.svelte", async () => ({
    default: (await import("../../../Components/Cowebsites/ArtifactTestStub.svelte")).default,
}));
vi.mock("../../../Components/EmbedScreens/OpenHereItemIcon.svelte", async () => ({
    default: (await import("../../../Components/Cowebsites/ArtifactTestStub.svelte")).default,
}));
vi.mock("../../Library/TeamCopyStage.svelte", async () => ({
    default: (await import("../../../Components/Cowebsites/ArtifactTestStub.svelte")).default,
}));
vi.mock("../../artifactBadge", () => ({ artifactBadge: () => ({ label: "DOC", color: "#000" }) }));
vi.mock("../../../Chat/Bricks/Templates/OpenTemplates", () => ({ openTemplateSheet: fixture.template }));
vi.mock("../../../Chat/ChatSheetStore", () => ({ lowerChatSheet: vi.fn() }));
vi.mock("../../../Stores/SideWindowInFrontStore", () => ({ bringOpenHereInFront: vi.fn() }));
vi.mock("../../../Stores/CoWebsiteStore", async () => {
    const { writable: store } = await import("svelte/store");
    const sites = store<unknown[]>([]);
    let next = 0;
    return {
        coWebsiteManager: { generateUniqueId: () => `site-${next++}` },
        coWebsites: {
            subscribe: sites.subscribe,
            add: (site: unknown) => sites.update((all) => [...all, site]),
            remove: (site: unknown) => sites.update((all) => all.filter((one) => one !== site)),
        },
        openedByPersonCoWebsite: (site: unknown) => {
            fixture.sites.push(site);
            return site;
        },
    };
});

// Long enough for an answer to arrive and be drawn
const settle = () => vi.advanceTimersByTimeAsync(0).then(tick);
const opened = (version: number, urlExpiresAt?: string) => ({
    title: "Moon Maze",
    kind: "markdown",
    makerName: "",
    version,
    url: null,
    urlExpiresAt,
    content: "x",
});
const refused = () => Object.assign(new Error("refused"), { status: 404 });
const panelShows = (testid: string) => !!document.querySelector(`[data-testid="${testid}"]`);
let panel: Panel | undefined;
function mount() {
    const site = new ShowcaseWorkCoWebsite(
        "falcon",
        "e1",
        { title: "Moon Maze", kind: "markdown", universe: "Falcon Team", maker: "By Sara" },
        1
    );
    panel = new Panel({ target: document.body, props: { actualCowebsite: site, visible: true } });
    return site;
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
});
afterEach(() => {
    panel?.$destroy();
    panel = undefined;
    document.body.innerHTML = "";
    vi.useRealTimers();
});

describe("the window of a members-only work", () => {
    it("asks again when its card is tapped after a refusal, and not while it is showing", async () => {
        fixture.openEntry.mockRejectedValueOnce(refused()).mockResolvedValue(opened(1));
        const site = mount();
        await settle();
        expect(panelShows("showcaseWorkGone")).toBe(true);
        site.asked.update((times) => times + 1);
        await settle();
        expect(fixture.openEntry).toHaveBeenCalledTimes(2);
        expect(panelShows("showcaseWorkGone")).toBe(false);
        site.asked.update((times) => times + 1);
        await settle();
        expect(fixture.openEntry).toHaveBeenCalledTimes(2);
    });

    it("asks once for a newer version it finds on coming back", async () => {
        fixture.openEntry.mockResolvedValueOnce(opened(1)).mockResolvedValue(opened(2));
        fixture.getShowcase.mockResolvedValue({
            entries: [{ entryId: "e1", membersOnly: true, version: 2 }],
            mine: [],
            offered: [],
        });
        const site = mount();
        await settle();
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(fixture.openEntry).toHaveBeenCalledTimes(2);
        expect(get(site.version)).toBe(2);
    });

    it.each([
        ["the person has no Showcase any more", null],
        [
            "only its nameless place is left",
            { entries: [{ entryId: "e1", membersOnly: true, unavailable: true, version: 1 }], mine: [], offered: [] },
        ],
    ])("comes down on coming back when %s", async (_, view) => {
        fixture.openEntry.mockResolvedValue(opened(1));
        fixture.getShowcase.mockResolvedValue(view);
        const site = mount();
        await settle();
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(panelShows("showcaseWorkGone")).toBe(true);
        expect(get(site.summary).maker).toBe("");
    });

    it("says why it closed after an hour, and reopens", async () => {
        fixture.openEntry.mockResolvedValue(opened(1, new Date(Date.now() + 1000).toISOString()));
        mount();
        await settle();
        await vi.advanceTimersByTimeAsync(1001);
        await tick();
        expect(document.body.textContent).toContain("Closed after an hour, so the Showcase stays with its members");
        const reopen = document.querySelector<HTMLButtonElement>('[data-testid="showcaseWorkReopen"]');
        expect(reopen?.textContent?.trim()).toBe("Reopen");
        reopen?.click();
        await settle();
        expect(fixture.openEntry).toHaveBeenCalledTimes(2);
    });
});

describe("opening a members-only work", () => {
    const entry = { entryId: "e1", subjectId: "w1", kind: "artifact", title: "Moon Maze", version: 1 } as ShowcaseEntry;

    it("adds one window, and asks an open one again with its name and maker back", async () => {
        await openShowcaseWork("falcon", "Falcon Team", entry, "By Sara");
        // What a refusal writes over them
        (fixture.sites[0] as ShowcaseWorkCoWebsite).summary.update((s) => ({ ...s, title: "No", maker: "" }));
        await openShowcaseWork("falcon", "Falcon Team", { ...entry, version: 2 }, "By Sara");
        expect(fixture.sites).toHaveLength(1);
        const site = fixture.sites[0] as ShowcaseWorkCoWebsite;
        expect(get(site.version)).toBe(2);
        expect(get(site.asked)).toBe(1);
        expect(get(site.summary)).toMatchObject({ title: "Moon Maze", maker: "By Sara" });
    });

    it("opens a Brick template on its sheet, at the newest version for its maker", async () => {
        await openShowcaseWork("falcon", "Falcon Team", { ...entry, kind: "brick_template", newerVersion: 3 }, "");
        expect(fixture.template).toHaveBeenCalledWith("w1", { version: 3 });
    });
});
