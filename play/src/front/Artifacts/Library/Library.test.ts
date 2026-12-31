import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import TeamCopyCowebsiteComponent from "../../Components/Cowebsites/TeamCopyCowebsiteComponent.svelte";
import { TeamCopyCoWebsite } from "../../WebRtc/CoWebsite/TeamCopyCoWebsite";
import { libraryWords, fill } from "../../../i18n/library";
import { fetchTeams, listItems, listShelves, openItem } from "./api";
import { defaultTeam, isNew, markSeen, roomUniverse } from "./state";
import LibraryTab from "./LibraryTab.svelte";

// The game's settings are read from window.env as modules load
vi.hoisted(() => {
    (window as unknown as { env: object }).env = {};
});
vi.mock("../../../i18n/i18n-svelte", async () => {
    const { readable, writable } = await import("svelte/store");
    const text: unknown = new Proxy(function () {}, { get: () => text, apply: () => "text" });
    return { locale: writable("en-US"), default: readable(text) };
});
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: { getAuthToken: () => "session", isLogged: () => true, getLocalUser: () => ({ uuid: "sara" }) },
}));
vi.mock("../../Components/EmbedScreens/OpenHereRow.svelte", async () => await import("../testStub.svelte"));
vi.mock("../artifactBadge", () => ({ artifactBadge: () => ({ label: "DOC", color: "#000" }) }));
vi.mock("../artifactCard", () => ({ artifactKindOf: (kind: string) => kind }));
vi.mock("../DailyPublishing/window", () => ({ showSharingResult: vi.fn() }));
vi.mock("./open", () => ({ openTeamCopy: vi.fn() }));
// The tests run Svelte's server build, where onMount does nothing: needed by the tab's action helpers
vi.mock("./portal", () => ({ overWindow: () => ({}) }));
vi.mock("./api", () => ({
    addCopy: vi.fn(),
    checkCopy: vi.fn(),
    codeOf: (error: { code?: string }) => error.code,
    fetchTeams: vi.fn(),
    listItems: vi.fn(),
    listShelves: vi.fn(),
    openItem: vi.fn(),
    updateCopy: vi.fn(),
}));

const words = libraryWords("en-US");
const falcon = { id: "falcon", name: "Falcon Studio", slug: "falcon", members: 8 };
const rights = { add: true, organize: false, manage: false };
const item = {
    id: "i1",
    universeId: "falcon",
    title: "Launch plan",
    kind: "markdown",
    makerName: "Scout",
    addedByName: "Sara",
    latestVersion: 2,
    createdAt: "2026-12-10T07:00:00.000Z",
    updatedAt: "2026-12-10T07:00:00.000Z",
    withdrawn: false,
    shelfIds: [],
};
const openedItem = {
    item,
    version: {
        number: 2,
        title: "Launch plan",
        summary: null,
        addedByName: "Sara",
        sourceVersion: 2,
        createdAt: item.updatedAt,
        url: null,
        content: "Ship on Sunday",
    },
    you: rights,
};
const text = () => document.body.textContent?.replace(/\s+/g, " ") ?? "";
const settle = async () => {
    for (let i = 0; i < 8; i++) {
        // eslint-disable-next-line no-await-in-loop -- One turn of answers at a time
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
};

let shown: { $destroy(): void } | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => {
    shown?.$destroy();
    shown = undefined;
    vi.resetAllMocks();
    document.body.replaceChildren();
});

function openCopy(title = "Launch plan") {
    const cowebsite = new TeamCopyCoWebsite("falcon", "i1", { title, kind: "markdown", team: "" });
    shown = new TeamCopyCowebsiteComponent({
        target: document.body,
        props: { actualCowebsite: cowebsite, visible: true },
    });
    return cowebsite;
}

describe("a team copy's window", () => {
    it("shows a member the page", async () => {
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        vi.mocked(openItem).mockResolvedValue(openedItem);
        openCopy();
        await settle();
        expect(openItem).toHaveBeenCalledWith("i1", undefined);
        expect(text()).toContain("Ship on Sunday");
        expect(text()).toContain(fill(words.teamBar, { team: "Falcon Studio" }));
    });

    it("clears the new-version dot only once the latest version has opened", async () => {
        const changed = { ...item, updatedAt: new Date().toISOString() };
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        const answer = (number: number) => ({
            ...openedItem,
            item: changed,
            version: { ...openedItem.version, number },
        });
        vi.mocked(openItem).mockRejectedValueOnce(new Error("offline"));
        const cowebsite = openCopy();
        await settle();
        expect(isNew(changed)).toBe(true);
        vi.mocked(openItem).mockResolvedValueOnce(answer(1));
        cowebsite.version.set(1);
        await settle();
        expect(isNew(changed)).toBe(true);
        vi.mocked(openItem).mockResolvedValueOnce(answer(2));
        cowebsite.version.set(undefined);
        await settle();
        expect(isNew(changed)).toBe(false);
    });

    it("reads again when it is opened after a newer version landed", async () => {
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        vi.mocked(openItem).mockResolvedValue(openedItem);
        const cowebsite = openCopy();
        await settle();
        cowebsite.newest.set(2);
        await settle();
        expect(openItem).toHaveBeenCalledTimes(1);
        cowebsite.newest.set(3);
        await settle();
        expect(openItem).toHaveBeenCalledTimes(2);
    });

    it("drops a load still on its way when a newer version is asked for", async () => {
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        const third = { ...openedItem, version: { ...openedItem.version, number: 3, content: "Ship on Monday" } };
        let answerFirst: (value: typeof openedItem) => void = () => {};
        vi.mocked(openItem)
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    answerFirst = resolve;
                })
            )
            .mockResolvedValueOnce(third);
        const cowebsite = openCopy();
        await settle();
        cowebsite.newest.set(3);
        await settle();
        answerFirst(openedItem);
        await settle();
        expect(openItem).toHaveBeenCalledTimes(2);
        expect(text()).toContain("Ship on Monday");
        expect(text()).not.toContain("Ship on Sunday");
    });

    it("gives someone outside the team neither the title nor the page", async () => {
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [], left: [] });
        openCopy("");
        await settle();
        expect(openItem).not.toHaveBeenCalled();
        expect(text()).toContain(words.membersOnly);
        expect(text()).not.toContain("Launch plan");
    });

    it("takes the page away from someone removed while it was open", async () => {
        vi.mocked(fetchTeams).mockResolvedValueOnce({ teams: [falcon], left: [] });
        vi.mocked(openItem).mockResolvedValue(openedItem);
        openCopy();
        await settle();
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [], left: [] });
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(text()).toContain(fill(words.leftTitle, { team: "Falcon Studio" }));
        expect(text()).not.toContain("Ship on Sunday");
        expect(text()).not.toContain("Launch plan");
    });

    it("takes a text document down after an hour, though it has no address that runs out", async () => {
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        vi.mocked(openItem).mockResolvedValue(openedItem);
        vi.useFakeTimers();
        try {
            openCopy();
            await vi.advanceTimersByTimeAsync(59 * 60_000);
            expect(text()).toContain("Ship on Sunday");
            await vi.advanceTimersByTimeAsync(2 * 60_000);
            expect(text()).not.toContain("Ship on Sunday");
            expect(text()).toContain(words.reopen);
        } finally {
            vi.useRealTimers();
        }
    });

    it("takes the page down when coming back to it and membership cannot be checked", async () => {
        vi.mocked(fetchTeams).mockResolvedValueOnce({ teams: [falcon], left: [] });
        vi.mocked(openItem).mockResolvedValue(openedItem);
        openCopy();
        await settle();
        vi.mocked(fetchTeams).mockRejectedValueOnce(new Error("offline"));
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(text()).not.toContain("Ship on Sunday");
        // Trying again brings it back once the server answers
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        document.querySelector<HTMLButtonElement>(".state button")?.click();
        await settle();
        expect(text()).toContain("Ship on Sunday");
    });
});

describe("the Library tab, coming back to the window", () => {
    const kite = { id: "kite", name: "Kite Lab", slug: "kite", members: 3 };
    async function openLibrary(teams: (typeof falcon)[]) {
        vi.mocked(fetchTeams).mockResolvedValue({ teams, left: [] });
        vi.mocked(listShelves).mockResolvedValue({ shelves: [], you: rights });
        vi.mocked(listItems).mockImplementation((id) =>
            Promise.resolve({ items: id === "falcon" ? [item] : [], next: null, you: rights })
        );
        shown = new LibraryTab({ target: document.body, props: { visible: true, teamId: "falcon" } });
        await settle();
        expect(text()).toContain("Launch plan");
    }
    const comeBack = async () => {
        window.dispatchEvent(new Event("focus"));
        await settle();
    };

    it("never shows one collection's copies under another's name, however slowly they arrive", async () => {
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        vi.mocked(listShelves).mockResolvedValue({
            shelves: [
                { id: "a", kind: "collection", name: "Alpha", itemCount: 1 },
                { id: "b", kind: "collection", name: "Bravo", itemCount: 1 },
            ],
            you: rights,
        });
        const waiting = new Map<string, (title: string) => void>();
        vi.mocked(listItems).mockImplementation((_id, options) => {
            const shelfId = options?.shelfId;
            if (!shelfId) return Promise.resolve({ items: [item], next: null, you: rights });
            return new Promise((resolve) => {
                waiting.set(shelfId, (title) =>
                    resolve({ items: [{ ...item, id: shelfId, title }], next: null, you: rights })
                );
            });
        });
        shown = new LibraryTab({ target: document.body, props: { visible: true, teamId: "falcon" } });
        await settle();
        const tile = (name: string) =>
            [...document.querySelectorAll<HTMLButtonElement>("button.tile")]
                .find((button) => button.textContent?.includes(name))
                ?.click();
        tile("Alpha");
        await settle();
        document.querySelector<HTMLButtonElement>('[data-testid="savedBack"]')?.click();
        await settle();
        tile("Bravo");
        await settle();
        waiting.get("b")?.("Only in Bravo");
        await settle();
        waiting.get("a")?.("Only in Alpha");
        await settle();
        expect(text()).toContain("Only in Bravo");
        expect(text()).not.toContain("Only in Alpha");
    });

    it("goes back from a collection to Collections, where it was opened from, and then home", async () => {
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        vi.mocked(listShelves).mockResolvedValue({
            shelves: ["Alpha", "Bravo", "Charlie", "Delta", "Echo"].map((name) => ({
                id: name,
                kind: "collection" as const,
                name,
                itemCount: 1,
            })),
            you: rights,
        });
        vi.mocked(listItems).mockResolvedValue({ items: [item], next: null, you: rights });
        shown = new LibraryTab({ target: document.body, props: { visible: true, teamId: "falcon" } });
        await settle();
        const heading = () => document.querySelector(".page-top h2")?.textContent?.trim();
        const back = () => document.querySelector<HTMLButtonElement>('[data-testid="savedBack"]');
        const seeAll = [...document.querySelectorAll<HTMLButtonElement>("button.link")].pop();
        seeAll?.focus();
        seeAll?.click();
        await settle();
        expect(heading()).toBe(words.collections);
        expect(document.activeElement).toBe(back());
        const echo = () =>
            [...document.querySelectorAll<HTMLButtonElement>("button.tile")].find((tile) =>
                tile.textContent?.includes("Echo")
            );
        echo()?.focus();
        echo()?.click();
        await settle();
        expect(heading()).toBe("Echo");
        back()?.click();
        await settle();
        expect(heading()).toBe(words.collections);
        await vi.waitFor(() => expect(document.activeElement).toBe(echo()));
        back()?.click();
        await settle();
        expect(back()).toBeNull();
    });

    it("takes a collection's small pictures away once it was emptied by someone else", async () => {
        const picture = { card: "https://files.example/old.webp", clip: null };
        const shelf = { id: "a", kind: "collection" as const, name: "Alpha", itemCount: 1 };
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(private report: (entries: { isIntersecting: boolean }[]) => void) {}
                observe() {
                    this.report([{ isIntersecting: true }]);
                }
                disconnect() {}
            }
        );
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        vi.mocked(listShelves).mockResolvedValue({ shelves: [shelf], you: rights });
        const old = { ...item, id: "old", shelfIds: ["a"], pictures: picture };
        vi.mocked(listItems).mockImplementation((_id, options) =>
            Promise.resolve({ items: options?.shelfId ? [old] : [item], next: null, you: rights })
        );
        shown = new LibraryTab({ target: document.body, props: { visible: true, teamId: "falcon" } });
        await settle();
        await vi.waitFor(() => expect(document.querySelector(`.mosaic img[src="${picture.card}"]`)).not.toBeNull());
        vi.mocked(listShelves).mockResolvedValue({ shelves: [{ ...shelf, itemCount: 0 }], you: rights });
        vi.mocked(listItems).mockImplementation((_id, options) =>
            Promise.resolve({ items: options?.shelfId ? [] : [item], next: null, you: rights })
        );
        await comeBack();
        await vi.waitFor(() => expect(document.querySelector(".mosaic")).not.toBeNull());
        expect(document.querySelector(".mosaic img")).toBeNull();
        vi.unstubAllGlobals();
    });

    it("reads its teams again, so a team they were removed from leaves with its titles", async () => {
        await openLibrary([falcon, kite]);
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [kite], left: [] });
        await comeBack();
        expect(text()).not.toContain("Launch plan");
        expect(text()).toContain("Kite Lab");
    });

    it("keeps what is shown while the answer is on its way, and takes it down if it cannot be asked", async () => {
        await openLibrary([falcon]);
        let fail: (reason: Error) => void = () => undefined;
        vi.mocked(fetchTeams).mockReturnValue(
            new Promise((_, reject) => {
                fail = reject;
            })
        );
        await comeBack();
        expect(text()).toContain("Launch plan");
        fail(new Error("offline"));
        await settle();
        expect(text()).not.toContain("Launch plan");
        expect(text()).toContain(words.retry);
    });
});

describe("the Library's removed list", () => {
    it("says why Universe removed a copy and offers no way to put that one back", async () => {
        const manager = { add: true, organize: true, manage: true };
        const gone = { ...item, withdrawn: true };
        vi.mocked(fetchTeams).mockResolvedValue({ teams: [falcon], left: [] });
        vi.mocked(listShelves).mockResolvedValue({ shelves: [], you: manager });
        vi.mocked(listItems).mockResolvedValue({
            items: [
                gone,
                { ...gone, id: "i2", title: "Prize draw", removedByUniverse: { reason: "It asks people to pay." } },
            ],
            next: null,
            you: manager,
        });
        shown = new LibraryTab({ target: document.body, props: { visible: true, teamId: "falcon" } });
        await settle();
        const buttons = () => [...document.querySelectorAll("button")];
        buttons()
            .find((button) => button.textContent?.startsWith(words.removed))
            ?.click();
        await settle();
        expect(text()).toContain("Prize draw");
        expect(text()).toContain(words.removedByUniverse);
        expect(text()).toContain("It asks people to pay.");
        expect(buttons().filter((button) => button.textContent === words.putBack)).toHaveLength(1);
    });
});

describe("what this browser remembers", () => {
    it("starts on the room's own team", () => {
        const other = { ...falcon, id: "owl", slug: "owl" };
        expect(roomUniverse("/@/owl/world/room")).toBe("owl");
        expect(defaultTeam([falcon, other], "owl")?.id).toBe("owl");
        expect(defaultTeam([falcon, other], undefined)?.id).toBe("falcon");
    });

    it("marks a recent change by someone else as new until it is opened", () => {
        const now = Date.parse("2026-12-12T00:00:00.000Z");
        expect(isNew(item, now)).toBe(true);
        expect(isNew({ ...item, mine: true }, now)).toBe(false);
        expect(isNew(item, now + 30 * 86_400_000)).toBe(false);
        markSeen(item);
        expect(isNew(item, now)).toBe(false);
        expect(isNew({ ...item, latestVersion: 3 }, now)).toBe(true);
    });
});
