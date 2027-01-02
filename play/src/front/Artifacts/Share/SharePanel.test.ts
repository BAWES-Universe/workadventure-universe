// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { tick } from "svelte";
import type { LibraryTeam } from "../../../common/Library";
import { sharePanelWords } from "../../../i18n/sharePanel";
import { libraryWords, fill } from "../../../i18n/library";
import { discoverWords } from "../../../i18n/discoverShare";
import { setLocale } from "../../../i18n/i18n-svelte";
import type { DiscoverStatus, Shelf } from "../Discover/api";
import { fetchArtifactPicture } from "../ArtifactApi";
import { discoverShare } from "../Discover/shareState";
import { actions, model } from "./testModel";
import type { ShareActions, ShareModel } from "./model";
import SharePanel from "./SharePanel.svelte";

const orbit = vi.hoisted(() => ({
    post: vi.fn(),
    checkCopy: vi.fn(),
    addCopy: vi.fn(),
    followCopy: vi.fn(),
    updateCopy: vi.fn(),
    withdrawCopy: vi.fn(),
    fetchTeams: vi.fn(),
}));

vi.hoisted(() => {
    (window as unknown as { env: object }).env = {};
});
vi.mock("../../../i18n/i18n-svelte", async () => {
    const { readable, writable } = await import("svelte/store");
    const text: unknown = new Proxy(function () {}, { get: () => text, apply: () => "" });
    const locale = writable("en-US");
    return { locale, setLocale: locale.set, default: readable(text) };
});
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => "maker", isLogged: () => true },
}));
vi.mock("../ArtifactApi", () => ({
    post: orbit.post,
    fetchArtifactPicture: vi.fn().mockResolvedValue({ picture: null, createdAt: "today" }),
}));
vi.mock("../Library/api", () => ({
    checkCopy: orbit.checkCopy,
    addCopy: orbit.addCopy,
    followCopy: orbit.followCopy,
    updateCopy: orbit.updateCopy,
    withdrawCopy: orbit.withdrawCopy,
    fetchTeams: orbit.fetchTeams,
    codeOf: (error: { code?: string }) => error?.code,
}));
vi.mock("../DailyPublishing/window", () => ({ showSharingResult: vi.fn() }));

const words = sharePanelWords("en-US");
const ar = sharePanelWords("ar-SA");
const off: DiscoverStatus = {
    itemId: "i",
    state: "off",
    on: false,
    version: null,
    reason: null,
    shelf: { chosen: null, source: null, maker: { state: "unanswered", shelfId: null }, auto: null, lock: null },
};
const checking: DiscoverStatus = { ...off, on: true, state: "checking", version: 2 };
const listed: DiscoverStatus = {
    ...checking,
    state: "on_discover",
    shelf: { ...off.shelf, chosen: "games", auto: "games" },
};
const shelves: Shelf[] = [
    { id: "new", label: { en: "New", ar: "الجديد" }, slug: "new", artifactsOnly: false },
    { id: "games", label: { en: "Games", ar: "ألعاب" }, slug: "games", artifactsOnly: true },
    { id: "work", label: { en: "Work", ar: "عمل" }, slug: "work", artifactsOnly: false },
];
const studio: LibraryTeam = { id: "sunny", name: "Sunny Studio", slug: "sunny", members: 4 };
const copy = {
    itemId: "c1",
    sourceVersion: 2,
    latestVersion: 1,
    updatedAt: "2026-12-12T09:00:00Z",
    addedAt: "2026-12-10T09:00:00Z",
    mine: true,
    follows: true,
    behind: false,
};
const holds = (over: Partial<typeof copy> = {}, team: LibraryTeam = studio): LibraryTeam => ({
    ...team,
    copy: { ...copy, ...over },
});

let panel: { $destroy(): void; $set(props: object): void } | undefined;
let did: ShareActions;

const flush = async (turns = 8): Promise<void> => {
    if (!turns) return;
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
    await flush(turns - 1);
};
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = () => document.body.textContent?.replace(/\s+/g, " ") ?? "";
const press = async (id: string) => {
    const button = byTestId(id);
    if (!button) throw new Error(`No ${id}`);
    button.click();
    await flush();
};

async function show(
    over: Partial<ShareModel> = {},
    options: {
        status?: DiscoverStatus;
        teams?: LibraryTeam[];
        start?: "main" | "why";
        ask?: ShareActions["askBrick"];
        readFailsOnce?: boolean;
    } = {}
) {
    orbit.post.mockResolvedValue({ teams: options.teams ?? [] });
    const client = {
        getDiscoverStatus: vi.fn().mockResolvedValue({ discover: options.status ?? off }),
        setDiscover: vi.fn().mockResolvedValue({ discover: options.status ?? checking }),
        getShelves: vi.fn().mockResolvedValue(shelves),
        requestReview: vi.fn().mockResolvedValue({ requested: true }),
    };
    if (options.readFailsOnce) client.getDiscoverStatus.mockRejectedValueOnce(new Error("offline"));
    const discovery = discoverShare("summer", () => Promise.resolve(client), vi.fn().mockResolvedValue(undefined));
    const data = model(over);
    discovery.connect(true, data.publication, "en-US");
    did = { ...actions(), askBrick: options.ask };
    panel = new SharePanel({
        target: document.body,
        props: { model: data, actions: did, discovery, start: options.start ?? "main" },
    });
    await flush();
    return { client, discovery, data };
}

beforeEach(() => {
    vi.clearAllMocks();
    setLocale("en-US");
});
afterEach(() => {
    panel?.$destroy();
    panel = undefined;
    document.body.innerHTML = "";
});

describe("the Share panel as drawn", () => {
    it("has one coloured button, who can open it in one line, and Discover off with Add", async () => {
        await show();
        expect(document.querySelectorAll(".share-panel .go")).toHaveLength(1);
        expect(byTestId("artifactCopyLink")).not.toBeNull();
        expect(byTestId("shareStrip")).toBeNull();
        expect(byTestId("shareDiscover")?.getAttribute("data-state")).toBe("off");
        expect(byTestId("shareDiscover")?.textContent).toContain(words.everyoneFind);
        // In no universe with a Library: no row for one
        expect(byTestId("shareLibrary")).toBeNull();
        expect(document.querySelector(".share-panel select")).toBeNull();
    });

    it("shows the strip only when there is something newer, and names only the Libraries that follow", async () => {
        const behindOne = { id: "kite", name: "Kite Lab", slug: "kite", members: 2 };
        await show(
            { publication: { kind: "published", version: 2, at: "2026-12-12T09:00:00Z", changes: true }, latest: 3 },
            { teams: [holds(), holds({ follows: false, behind: true, itemId: "c2" }, behindOne)], status: listed }
        );
        const line = byTestId("shareStripLine")?.textContent ?? "";
        expect(line).toContain("Sunny Studio");
        expect(line).not.toContain("Kite Lab");
        expect(line).toContain(words.leavesDiscover);
        expect(document.querySelectorAll(".share-panel .go")).toHaveLength(1);
        await press("artifactDraftPublish");
        expect(did.publish).toHaveBeenCalledOnce();
    });

    it("offers Update with no link when the Library is behind, and never opens a link with it", async () => {
        orbit.updateCopy.mockResolvedValue({});
        await show(
            { openScope: "me", publication: { kind: "none" }, linkOpens: false, latest: 3, shownVersion: 3 },
            { teams: [holds({ sourceVersion: 2, latestVersion: 2, behind: true })] }
        );
        expect(byTestId("shareStripLine")?.textContent).toContain("The link stays off");
        await press("shareStripUpdate");
        expect(orbit.updateCopy).toHaveBeenCalledWith("c1", 3, 2);
        expect(did.setAccess).not.toHaveBeenCalled();
        expect(did.publish).not.toHaveBeenCalled();
    });

    it("updates one place at a time, says which one failed and asks only that one again", async () => {
        const kite = { id: "kite", name: "Kite Lab", slug: "kite", members: 2 };
        const behindBoth = [holds({ behind: true }), holds({ behind: true, itemId: "c2" }, kite)];
        orbit.updateCopy.mockResolvedValueOnce({}).mockRejectedValueOnce({ status: 403, code: "no_authority" });
        const after = [holds(), behindBoth[1]];
        await show(
            { openScope: "me", publication: { kind: "none" }, linkOpens: false, latest: 3 },
            { teams: behindBoth }
        );
        orbit.post.mockResolvedValue({ teams: after });
        await press("shareStripUpdate");
        await vi.waitFor(() => expect(orbit.updateCopy).toHaveBeenCalledTimes(2));
        await flush();
        const strip = byTestId("shareStrip")?.textContent ?? "";
        expect(strip).toContain("Kite Lab");
        expect(strip).not.toContain("Sunny Studio");
        orbit.updateCopy.mockResolvedValueOnce({});
        await press("shareStripUpdate");
        await vi.waitFor(() => expect(orbit.updateCopy).toHaveBeenCalledTimes(3));
        expect(orbit.updateCopy).toHaveBeenLastCalledWith("c2", 3, 1);
    });

    it("keeps why each team was not updated, whatever the one after it did", async () => {
        const kite = { id: "kite", name: "Kite Lab", slug: "kite", members: 2 };
        const behindBoth = [holds({ behind: true }), holds({ behind: true, itemId: "c2" }, kite)];
        const data = { openScope: "me", publication: { kind: "none" } as const, linkOpens: false, latest: 3 };
        const lines = () =>
            [...document.querySelectorAll('[data-testid="shareStripRefused"]')].map((one) => one.textContent);
        // The first fails and the second works
        orbit.updateCopy.mockRejectedValueOnce({ status: 403, code: "no_authority" }).mockResolvedValueOnce({});
        await show(data, { teams: behindBoth });
        orbit.post.mockResolvedValue({ teams: [behindBoth[0], holds({}, kite)] });
        await press("shareStripUpdate");
        await vi.waitFor(() => expect(orbit.updateCopy).toHaveBeenCalledTimes(2));
        await flush();
        expect(lines()).toHaveLength(1);
        expect(lines()[0]).toContain(libraryWords("en-US").refusedTitle);
        // Asking again clears its line when it works, and asks nobody else
        orbit.updateCopy.mockResolvedValueOnce({});
        orbit.post.mockResolvedValue({ teams: [holds(), holds({}, kite)] });
        await press("shareStripUpdate");
        await vi.waitFor(() => expect(orbit.updateCopy).toHaveBeenCalledTimes(3));
        await flush();
        expect(orbit.updateCopy).toHaveBeenLastCalledWith("c1", 3, 1);
        expect(lines()).toHaveLength(0);
    });

    it("names each team when several fail, and asks every one even if a read in between fails", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const kite = { id: "kite", name: "Kite Lab", slug: "kite", members: 2 };
        const behindBoth = [holds({ behind: true }), holds({ behind: true, itemId: "c2" }, kite)];
        orbit.updateCopy.mockRejectedValue({ status: 500, code: "failed" });
        await show(
            { openScope: "me", publication: { kind: "none" }, linkOpens: false, latest: 3 },
            { teams: behindBoth }
        );
        orbit.post.mockRejectedValueOnce({ status: 500, code: "failed" }).mockResolvedValue({ teams: behindBoth });
        await press("shareStripUpdate");
        await vi.waitFor(() => expect(orbit.updateCopy).toHaveBeenCalledTimes(2));
        await flush();
        const lines = [...document.querySelectorAll('[data-testid="shareStripRefused"]')].map((one) => one.textContent);
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain("Sunny Studio");
        expect(lines[1]).toContain("Kite Lab");
        warn.mockRestore();
    });

    it("keeps what failed said when the Libraries cannot be read after, and Try again reads before anything", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const kite = { id: "kite", name: "Kite Lab", slug: "kite", members: 2 };
        const behindBoth = [holds({ behind: true }), holds({ behind: true, itemId: "c2" }, kite)];
        orbit.updateCopy.mockRejectedValue({ status: 500, code: "failed" });
        await show(
            { openScope: "me", publication: { kind: "none" }, linkOpens: false, latest: 3 },
            { teams: behindBoth }
        );
        orbit.post.mockRejectedValue({ status: 500, code: "failed" });
        await press("shareStripUpdate");
        await vi.waitFor(() => expect(orbit.updateCopy).toHaveBeenCalledTimes(2));
        await flush();
        const row = byTestId("shareLibraryUnknown")?.textContent ?? "";
        expect(row).toContain("Sunny Studio");
        expect(row).toContain("Kite Lab");
        orbit.post.mockResolvedValue({ teams: behindBoth });
        (byTestId("shareLibraryUnknown")?.querySelector("button") as HTMLButtonElement).click();
        await vi.waitFor(() => expect(byTestId("shareStrip")).not.toBeNull());
        expect(document.querySelectorAll('[data-testid="shareStripRefused"]')).toHaveLength(2);
        expect(orbit.updateCopy).toHaveBeenCalledTimes(2);
        warn.mockRestore();
    });

    it("never says Just you when a Library has it: names one, counts several", async () => {
        const kite = { id: "kite", name: "Kite Lab", slug: "kite", members: 2 };
        const data = { openScope: "me", publication: { kind: "none" } as const, linkOpens: false };
        await show(data, { teams: [holds()] });
        expect(byTestId("shareAccess")?.textContent).toContain(fill(words.onlyYouAnd, { team: "Sunny Studio" }));
        expect(byTestId("shareAccess")?.textContent).not.toContain(words.justYou);
        panel?.$destroy();
        document.body.innerHTML = "";
        await show(data, { teams: [holds(), holds({ itemId: "c2" }, kite)] });
        expect(byTestId("shareAccess")?.textContent).toContain(fill(words.onlyYouAndTeams, { count: 2 }));
    });

    it("does not claim Just you while the Libraries could not be read", async () => {
        orbit.post.mockRejectedValue({ status: 500, code: "failed" });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const discovery = discoverShare("summer", () => Promise.reject(new Error("offline")));
        panel = new SharePanel({
            target: document.body,
            props: {
                model: model({ openScope: "me", publication: { kind: "none" }, linkOpens: false }),
                actions: actions(),
                discovery,
            },
        });
        await flush();
        expect(byTestId("shareAccess")?.textContent).toContain(words.linkOff);
        expect(byTestId("shareAccess")?.textContent).not.toContain(words.justYou);
        // Not read is not "no Library": the row says so and offers to read again
        expect(byTestId("shareLibraryUnknown")?.textContent).toContain(words.unknown);
        orbit.post.mockResolvedValue({ teams: [holds()] });
        byTestId("shareLibraryUnknown")?.querySelector("button")?.click();
        await flush();
        expect(byTestId("shareLibraryUnknown")).toBeNull();
        expect(byTestId("shareLibrary")?.textContent).toContain(words.inLibrary);
        orbit.post.mockRejectedValue({ status: 500, code: "failed" });
        panel?.$destroy();
        document.body.replaceChildren();
        panel = new SharePanel({
            target: document.body,
            props: {
                model: model({ openScope: "me", publication: { kind: "none" }, linkOpens: false }),
                actions: actions(),
                discovery,
            },
        });
        await flush();
        await press("shareAccess");
        expect(text()).not.toContain(words.justYou);
        expect(text()).not.toContain(words.nobodyElse);
        warn.mockRestore();
    });
});

describe("stopping the link", () => {
    it("asks first, lists only what is true, and Cancel changes nothing", async () => {
        await show({}, { status: listed, teams: [holds()] });
        await press("shareAccess");
        await press("artifactOpenChat");
        const list = byTestId("shareStopList")?.textContent ?? "";
        expect(list).toContain(words.stopLink);
        expect(list).toContain(words.stopDiscover);
        expect(list).toContain(fill(words.stopKeeps, { team: "Sunny Studio" }));
        await press("shareStopKeep");
        expect(did.stop).not.toHaveBeenCalled();
        expect(did.setAccess).not.toHaveBeenCalled();
    });

    it("leaves out Discover and the Library where neither has it, and stops once on a double tap", async () => {
        await show();
        await press("shareAccess");
        await press("artifactOpenChat");
        expect(byTestId("shareStopList")?.querySelectorAll("li")).toHaveLength(1);
        let done: (value: boolean) => void = () => undefined;
        vi.mocked(did.stop).mockReturnValue(
            new Promise((resolve) => {
                done = resolve;
            })
        );
        const yes = byTestId("shareStopYes") as HTMLButtonElement;
        yes.click();
        yes.click();
        await flush();
        expect(did.stop).toHaveBeenCalledTimes(1);
        expect(did.stop).toHaveBeenCalledWith("me");
        done(true);
        await flush();
        expect(byTestId("shareAccess")).not.toBeNull();
    });
});

describe("stopping while Discover is still saving", () => {
    it("waits for the answer, so that the choice to list can be turned off too", async () => {
        const { client, discovery } = await show();
        await press("shareAccess");
        await press("artifactOpenChat");
        let answer: (value: unknown) => void = () => undefined;
        client.setDiscover.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        void discovery.save({ on: true });
        await flush();
        expect((byTestId("shareStopYes") as HTMLButtonElement).disabled).toBe(true);
        answer({ discover: checking });
        await flush();
        expect((byTestId("shareStopYes") as HTMLButtonElement).disabled).toBe(false);
    });
});

describe("stopping while a Library write is on its way", () => {
    it("waits until the Libraries are read again, so that the list names every one that keeps it", async () => {
        orbit.checkCopy.mockResolvedValue({ action: "add", version: 2 });
        orbit.addCopy.mockResolvedValue({});
        await show({}, { teams: [studio] });
        await press("shareLibraryAdd");
        let answer: (value: unknown) => void = () => undefined;
        orbit.post.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        await press("teamCopyAdd");
        document.querySelector<HTMLButtonElement>(".share-panel [data-back]")?.click();
        await flush();
        await press("shareAccess");
        await press("artifactOpenChat");
        expect((byTestId("shareStopYes") as HTMLButtonElement).disabled).toBe(true);
        answer({ teams: [holds()] });
        await flush();
        expect((byTestId("shareStopYes") as HTMLButtonElement).disabled).toBe(false);
        expect(byTestId("shareStopList")?.textContent).toContain(fill(words.stopKeeps, { team: "Sunny Studio" }));
    });
});

describe("stopping while the Libraries are not known", () => {
    it("waits for them to answer, and says one may still keep it when they could not be read", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        let answer: (error: object) => void = () => undefined;
        orbit.post.mockReturnValue(
            new Promise((_resolve, reject) => {
                answer = reject;
            })
        );
        const discovery = discoverShare("summer", () => Promise.reject(new Error("offline")));
        did = actions();
        panel = new SharePanel({ target: document.body, props: { model: model(), actions: did, discovery } });
        await flush();
        await press("shareAccess");
        await press("artifactOpenChat");
        expect((byTestId("shareStopYes") as HTMLButtonElement).disabled).toBe(true);
        expect(byTestId("shareStopList")?.textContent).not.toContain(words.stopMayKeep);
        answer({ status: 500, code: "failed" });
        await flush();
        expect((byTestId("shareStopYes") as HTMLButtonElement).disabled).toBe(false);
        expect(byTestId("shareStopList")?.textContent).toContain(words.stopMayKeep);
        warn.mockRestore();
    });
});

describe("one tap on Anyone with the link", () => {
    const unshared: Partial<ShareModel> = { openScope: "me", publication: { kind: "none" }, linkOpens: false };

    it("publishes and copies in that tap, and goes back to the panel", async () => {
        await show(unshared);
        await press("shareAccess");
        expect(byTestId("artifactOpenLink")?.textContent).toContain(words.publishes);
        byTestId("artifactOpenLink")?.click();
        // In the tap itself, for Safari's clipboard
        expect(did.publishAndCopy).toHaveBeenCalledOnce();
        expect(did.setAccess).not.toHaveBeenCalled();
        await flush();
        expect(byTestId("sharePanel")?.getAttribute("data-page")).toBe("main");
    });

    it("sends nothing out while an older version is on screen: the panel asks for the latest first", async () => {
        await show({ ...unshared, isLatest: false });
        await press("shareAccess");
        await press("artifactOpenLink");
        expect(did.publishAndCopy).not.toHaveBeenCalled();
        expect(did.setAccess).not.toHaveBeenCalled();
        expect(byTestId("sharePublishLatest")).not.toBeNull();
    });

    // Shared by link, never published: pages made before one tap
    const between: Partial<ShareModel> = {
        openScope: "link",
        publication: { kind: "notPublished" },
        linkOpens: false,
        justYouHelp: "It stays in your chat with Midas",
    };

    it("shows a page shared but never published as unshared, away from a nearby chat", async () => {
        await show({ ...between, inItsChat: false });
        expect(byTestId("shareAccess")?.textContent).toContain(words.justYou);
        expect(byTestId("shareAccess")?.textContent).toContain("It stays in your chat with Midas");
        expect(byTestId("shareAccess")?.textContent).not.toContain(words.anyone);
        await press("shareAccess");
        expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
        expect(byTestId("artifactOpenChat")?.textContent).toContain("It stays in your chat with Midas");
        expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("false");
        await press("artifactOpenLink");
        expect(did.publishAndCopy).toHaveBeenCalledOnce();
    });

    it("never says Just you of it inside its nearby chat, which can still open it", async () => {
        await show({ ...between, inItsChat: true });
        expect(byTestId("shareAccess")?.getAttribute("data-access")).toBe("chat");
        expect(byTestId("shareAccess")?.textContent).toContain(words.peopleHere);
        await press("shareAccess");
        expect(byTestId("artifactOpenChat")?.getAttribute("aria-checked")).toBe("true");
        expect(byTestId("artifactOpenMe")?.getAttribute("aria-checked")).toBe("false");
        expect(byTestId("artifactOpenLink")?.getAttribute("aria-checked")).toBe("false");
    });

    it("names the Library that holds it", async () => {
        await show({ ...between, inItsChat: false }, { teams: [holds()] });
        expect(byTestId("shareAccess")?.textContent).toContain(fill(words.onlyYouAnd, { team: "Sunny Studio" }));
    });
});

describe("Discover from Share", () => {
    it("says what listing does before it lists, and that it publishes too when nothing is published", async () => {
        await show({ publication: { kind: "notPublished" }, linkOpens: false });
        await press("shareDiscoverAdd");
        expect(text()).toContain(words.addExplain);
        expect(text()).toContain(words.alsoPublishes);
        expect(did.listOnDiscover).not.toHaveBeenCalled();
        await press("discoverConfirm");
        expect(did.listOnDiscover).toHaveBeenCalledOnce();
    });

    it("says See it on Discover only when it is really listed", async () => {
        await show({}, { status: checking });
        expect(byTestId("shareDiscover")?.getAttribute("data-state")).toBe("checking");
        expect(byTestId("shareSeeDiscover")).toBeNull();
        panel?.$destroy();
        document.body.innerHTML = "";
        await show({}, { status: listed });
        expect(byTestId("shareDiscover")?.textContent).toContain("On Discover · Games");
        await press("shareSeeDiscover");
        expect(did.seeOnDiscover).toHaveBeenCalledOnce();
    });

    it("uses the shelves Orbit returns, shows the one confirmed, and takes it off", async () => {
        const { client } = await show({}, { status: listed });
        await press("shareDiscover");
        byTestId("shareDiscover")?.querySelector("button")?.click();
        await flush();
        expect(byTestId("shareShelf-new")).toBeNull();
        expect(byTestId("shareShelf-games")?.getAttribute("aria-checked")).toBe("true");
        client.setDiscover.mockRejectedValue(new Error("offline"));
        await press("shareShelf-work");
        expect(client.setDiscover).toHaveBeenCalledWith("summer", { shelf: "work" });
        // Not saved: the chip stays on the one Orbit last confirmed
        expect(byTestId("shareShelf-games")?.getAttribute("aria-checked")).toBe("true");
        client.setDiscover.mockResolvedValue({ discover: off });
        await press("discoverRemove");
        expect(client.setDiscover).toHaveBeenLastCalledWith("summer", { on: false });
    });

    it("opens See why on the reason itself, and offers the Brick only what it can fix", async () => {
        const reason = { code: "policy", en: "It asks people to pay.", ar: "يطلب من الناس الدفع." };
        const ask = vi.fn();
        await show({}, { status: { ...checking, state: "needs_changes", reason }, start: "why", ask });
        expect(byTestId("sharePanel")?.getAttribute("data-page")).toBe("why");
        expect(text()).toContain(reason.en);
        expect(text()).toContain(words.works);
        await press("shareAskBrick");
        // In words of its own: a Brick cannot publish, so it is not asked to
        expect(ask).toHaveBeenCalledWith(expect.stringContaining(words.causePolicy));
        expect(ask).not.toHaveBeenCalledWith(expect.stringContaining(reason.en));
    });

    it("lets the maker stop asking for Discover from the reason, and leaves the link alone", async () => {
        const reason = { code: "policy", en: "It asks people to pay.", ar: "يطلب من الناس الدفع." };
        const { client } = await show({}, { status: { ...checking, state: "needs_changes", reason }, start: "why" });
        client.setDiscover.mockResolvedValue({ discover: off });
        await press("shareDontShow");
        expect(client.setDiscover).toHaveBeenCalledWith("summer", { on: false });
        expect(byTestId("sharePanel")?.getAttribute("data-page")).toBe("main");
        expect(did.stop).not.toHaveBeenCalled();
        expect(did.setAccess).not.toHaveBeenCalled();
    });

    it("offers no Brick button for a cause a Brick cannot fix", async () => {
        const reason = { code: "coverage_missing", en: "We can’t check its sound.", ar: "لا يمكننا فحص الصوت." };
        await show({}, { status: { ...checking, state: "cant_verify", reason }, start: "why", ask: vi.fn() });
        expect(text()).toContain(reason.en);
        expect(byTestId("shareAskBrick")).toBeNull();
    });

    it("does not say a partly read page broke a rule", async () => {
        const reason = { code: "partly_read_code", en: "It loads code from another website.", ar: "يحمّل برنامجًا." };
        await show({}, { status: { ...checking, state: "cant_verify", reason }, start: "why" });
        expect(byTestId("shareWhy")?.getAttribute("data-why")).toBe("reason");
        expect(text()).toContain(reason.en);
        expect(text()).not.toContain("rules");
    });

    const scam = { code: "policy_scam", en: "Server line.", ar: "سطر." };
    const refused: DiscoverStatus = { ...checking, state: "needs_changes", reason: scam, review: { state: "open" } };

    it("names the broken rule, and asks for a review once", async () => {
        const { client } = await show({}, { status: refused, start: "why", ask: vi.fn() });
        expect(text()).toContain(words.ruleScam);
        expect(text()).toContain(words.ruleScamBody);
        expect(text()).not.toContain(scam.en);
        const review = byTestId("shareReview") as HTMLButtonElement;
        review.click();
        review.click();
        await flush();
        expect(client.requestReview).toHaveBeenCalledTimes(1);
        expect(client.requestReview).toHaveBeenCalledWith("i");
        expect(text()).toContain(words.reviewTitle);
        expect(text()).toContain(fill(words.reviewAsked, { when: libraryWords("en-US").today }));
        expect(text()).toContain(words.noNeedToWait);
        expect(byTestId("shareReview")).toBeNull();
        // Still theirs to fix or to take off while a person looks
        expect(byTestId("shareAskBrick")).not.toBeNull();
        expect(byTestId("shareDontShow")).not.toBeNull();
    });

    it("says that a person kept it off, and does not offer to ask again", async () => {
        await show({}, { status: { ...refused, review: { state: "kept_off" } }, start: "why" });
        expect(text()).toContain(words.staysOff);
        expect(text()).toContain(words.agreesScam);
        expect(byTestId("shareReview")).toBeNull();
        expect(byTestId("shareDontShow")).not.toBeNull();
    });

    it("offers a review of a possible password or key, beside stopping the link", async () => {
        const reason = { code: "secret_found", en: "It may contain a key.", ar: "قد يحتوي على مفتاح." };
        await show(
            {},
            { status: { ...checking, state: "cant_verify", reason, review: { state: "open" } }, start: "why" }
        );
        expect(byTestId("shareReview")).not.toBeNull();
        expect(byTestId("shareStopForNow")).not.toBeNull();
    });

    it("offers no review where Orbit does not say one can be asked", async () => {
        const { client, discovery } = await show({}, { status: { ...refused, review: undefined }, start: "why" });
        expect(byTestId("shareReview")).toBeNull();
        await discovery.save({ review: true });
        expect(client.requestReview).not.toHaveBeenCalled();
    });

    it("shows what Orbit says now when there is nothing left to ask", async () => {
        const { client } = await show({}, { status: refused, start: "why" });
        client.requestReview.mockRejectedValue(Object.assign(new Error("already_reviewed"), { status: 409 }));
        client.getDiscoverStatus.mockResolvedValue({ discover: { ...refused, review: { state: "kept_off" } } });
        await press("shareReview");
        expect(text()).toContain(words.staysOff);
        expect(byTestId("shareReview")).toBeNull();
    });

    it("says it failed when the page can still be asked about", async () => {
        const { client } = await show({}, { status: refused, start: "why" });
        client.requestReview.mockRejectedValue(Object.assign(new Error("busy"), { status: 409 }));
        client.getDiscoverStatus.mockResolvedValue({ discover: refused });
        await press("shareReview");
        expect(byTestId("shareWhy")?.parentElement?.textContent).toContain(discoverWords("en-US").uncertain);
        expect(byTestId("shareReview")).not.toBeNull();
    });

    it("says it failed on a held page, whatever Orbit refused with", async () => {
        const { client } = await show(
            {},
            { status: { ...checking, state: "needs_changes", held: true }, start: "why" }
        );
        client.requestReview.mockRejectedValue(Object.assign(new Error("not_reviewable"), { status: 409 }));
        await press("shareReview");
        expect(text()).toContain(discoverWords("en-US").uncertain);
    });

    it("goes to the reason when See why is tapped while it is already open, each time", async () => {
        await show({}, { status: refused });
        const pageNow = () => byTestId("sharePanel")?.getAttribute("data-page");
        expect(pageNow()).toBe("main");
        const tap = async (whyAsked: number) => {
            panel?.$set({ whyAsked });
            await flush();
            expect(pageNow()).toBe("why");
            document.querySelector<HTMLButtonElement>(".share-panel [data-back]")?.click();
            await flush();
            expect(pageNow()).toBe("main");
        };
        await tap(1);
        await tap(2);
    });

    it("says it could not read the reason, and reads it again, when See why was the way in", async () => {
        await show({}, { status: refused, start: "why", readFailsOnce: true });
        expect(byTestId("shareWhy")).toBeNull();
        expect(text()).toContain("Couldn’t get its status");
        const retry = byTestId("shareWhyRetry") as HTMLButtonElement;
        retry.focus();
        retry.click();
        await tick();
        // Reading again is seen, not a button that seems to do nothing
        expect(byTestId("shareWhyLoading")).not.toBeNull();
        expect(byTestId("shareWhyRetry")).toBeNull();
        await flush();
        expect(byTestId("shareWhy")).not.toBeNull();
        const back = document.querySelector(".share-panel [data-back]") as HTMLElement;
        expect(document.activeElement).toBe(back);
        back.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await flush();
        expect(byTestId("sharePanel")?.getAttribute("data-page")).toBe("main");
    });

    it("keeps the keyboard in the panel when reading again finds nothing left to explain", async () => {
        await show({}, { status: { ...refused, state: "on_discover" }, start: "why", readFailsOnce: true });
        const retry = byTestId("shareWhyRetry") as HTMLButtonElement;
        retry.focus();
        retry.click();
        await flush();
        expect(byTestId("sharePanel")?.getAttribute("data-page")).toBe("main");
        expect(byTestId("sharePanel")?.contains(document.activeElement)).toBe(true);
    });

    it("keeps the keyboard in the panel once asked, so Escape still steps back", async () => {
        await show({}, { status: refused, start: "why" });
        const review = byTestId("shareReview") as HTMLButtonElement;
        review.focus();
        await press("shareReview");
        expect(byTestId("shareReview")).toBeNull();
        expect(document.activeElement?.hasAttribute("data-back")).toBe(true);
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await flush();
        expect(byTestId("sharePanel")?.getAttribute("data-page")).toBe("main");
    });

    it("asks for a review once where the page is held, right to left in Arabic", async () => {
        setLocale("ar-SA");
        const { client, discovery } = await show(
            {},
            { status: { ...checking, state: "needs_changes", held: true }, start: "why" }
        );
        expect(byTestId("sharePanel")?.getAttribute("dir")).toBe("rtl");
        expect(text()).toContain(ar.works);
        const review = byTestId("shareReview") as HTMLButtonElement;
        review.click();
        review.click();
        await flush();
        expect(client.requestReview).toHaveBeenCalledTimes(1);
        expect(client.requestReview).toHaveBeenCalledWith("i");
        // Held by the Universe team: not the maker's to take off from here
        expect(byTestId("shareDontShow")).toBeNull();
        expect(get(discovery).requested).toBe(true);
        expect((byTestId("shareReview") as HTMLButtonElement).disabled).toBe(true);
    });
});

describe("the Library from Share", () => {
    const words2 = libraryWords("en-US");

    it("has its row Members only, and adds only after the person says so, asking the Library to follow", async () => {
        orbit.checkCopy.mockResolvedValue({ action: "add", version: 2 });
        orbit.addCopy.mockResolvedValue({});
        await show({}, { teams: [studio] });
        expect(byTestId("shareLibrary")?.textContent).toContain(words.membersOnly);
        await press("shareLibraryAdd");
        expect(orbit.addCopy).not.toHaveBeenCalled();
        expect(text()).toContain(fill(words.keepsLast, { team: "Sunny Studio" }));
        await press("teamCopyAdd");
        expect(orbit.addCopy).toHaveBeenCalledWith("sunny", "summer", 2, undefined, true);
    });

    it("says why something the person may not add cannot be added, with no button", async () => {
        orbit.checkCopy.mockResolvedValue({ action: "none", reason: "no_authority", version: 2 });
        await show({}, { teams: [studio] });
        await press("shareLibraryAdd");
        expect(text()).toContain(words2.refusedTitle);
        expect(byTestId("teamCopyAdd")).toBeNull();
    });

    it("goes back to the panel, which offers Try again, when the Libraries cannot be read after a change", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        orbit.checkCopy.mockResolvedValue({ action: "add", version: 2 });
        orbit.addCopy.mockRejectedValue({ code: "library_full" });
        await show({}, { teams: [studio] });
        await press("shareLibraryAdd");
        orbit.post.mockRejectedValue({ status: 500, code: "failed" });
        await press("teamCopyAdd");
        expect(byTestId("sharePanel")?.getAttribute("data-page")).toBe("main");
        expect(byTestId("shareLibraryUnknown")?.textContent).toContain(words.retry);
        expect(byTestId("shareLibraryRefused")?.textContent).toContain("Sunny Studio");
        warn.mockRestore();
    });

    it("reads the picture again when another version is shown on the Library page", async () => {
        orbit.checkCopy.mockResolvedValue({ action: "add", version: 2 });
        const { data } = await show({}, { teams: [studio] });
        await press("shareLibraryAdd");
        vi.mocked(fetchArtifactPicture).mockClear();
        panel?.$set({ model: { ...data, shownVersion: 1 } });
        await flush();
        expect(vi.mocked(fetchArtifactPicture).mock.calls.map((call) => call[1])).toContain(1);
    });

    it("lets a person in several universes switch on the page", async () => {
        orbit.checkCopy.mockResolvedValue({ action: "add", version: 2 });
        const kite = { id: "kite", name: "Kite Lab", slug: "kite", members: 2 };
        await show({}, { teams: [studio, kite] });
        await press("shareLibraryAdd");
        const chips = [...document.querySelectorAll<HTMLButtonElement>(".share-panel .chip")];
        expect(chips.map((chip) => chip.textContent?.trim())).toEqual(["Sunny Studio", "Kite Lab"]);
        chips[1].click();
        await flush();
        expect(orbit.checkCopy).toHaveBeenLastCalledWith("kite", "summer", 2);
    });

    it("keeps an older Library copy updated in one tap, and a refusal says why and keeps the button", async () => {
        orbit.followCopy.mockRejectedValueOnce({ status: 403, code: "no_authority" }).mockResolvedValueOnce({});
        await show({}, { teams: [holds({ follows: false, behind: true })] });
        expect(byTestId("shareLibrary")?.textContent).toContain(words.olderVersion);
        byTestId("shareLibrary")?.querySelector("button")?.click();
        await flush();
        expect(text()).toContain(words.bringsPublished);
        await press("shareKeepUpdated");
        expect(text()).toContain(words2.refusedTitle);
        expect(byTestId("shareKeepUpdated")).not.toBeNull();
        orbit.post.mockResolvedValue({ teams: [holds()] });
        await press("shareKeepUpdated");
        expect(orbit.followCopy).toHaveBeenLastCalledWith("c1");
        expect(byTestId("shareKeepUpdated")).toBeNull();
    });

    it("works with an Orbit that has none of the new parts", async () => {
        orbit.post.mockRejectedValue({ status: 404, code: "not_found" });
        orbit.fetchTeams.mockResolvedValue({ teams: [holds({ follows: undefined, behind: undefined })] });
        orbit.addCopy.mockResolvedValue({});
        const discovery = discoverShare("summer", () => Promise.reject(new Error("offline")));
        panel = new SharePanel({
            target: document.body,
            props: { model: model(), actions: actions(), discovery },
        });
        await vi.waitFor(() => expect(byTestId("shareLibrary")?.textContent).toContain(words.inLibrary));
        byTestId("shareLibrary")?.querySelector("button")?.click();
        await flush();
        expect(byTestId("shareSeeLibrary")).not.toBeNull();
        // Nothing it could not do is offered
        expect(byTestId("shareKeepUpdated")).toBeNull();
        expect(byTestId("shareLibraryRemove")).toBeNull();
    });

    it("promises no update with Publish before adding, on an Orbit that does none", async () => {
        orbit.post.mockRejectedValue({ status: 404, code: "not_found" });
        orbit.fetchTeams.mockResolvedValue({ teams: [studio] });
        orbit.checkCopy.mockResolvedValue({ action: "add" });
        const discovery = discoverShare("summer", () => Promise.reject(new Error("offline")));
        panel = new SharePanel({ target: document.body, props: { model: model(), actions: actions(), discovery } });
        await vi.waitFor(() => expect(byTestId("shareLibraryAdd")).not.toBeNull());
        await press("shareLibraryAdd");
        expect(text()).toContain(fill(words.onlyMembers, { team: "Sunny Studio" }));
        expect(text()).not.toContain(words.updatesToo);
        // No row is left with only its picture
        const rows = [...document.querySelectorAll(".facts > div")];
        expect(rows).toHaveLength(2);
    });
});
