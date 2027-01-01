import type { Page } from "@playwright/test";
import { expect, join, press, roomUrl, test, withFrontModule } from "../lib/game";

// The local stack has no Orbit. Mount the real tab on the game's Vite origin and answer only
// its catalog requests. No sign-in, public listings or real team membership required.
async function mount(page: Page, tab: "Discover/Discover" | "Library/LibraryTab") {
    await withFrontModule(
        page,
        `src/front/Artifacts/${tab}.svelte`,
        `({ default: Tab }) => {
            const target = document.createElement("section");
            target.id = "local-catalog";
            target.style.cssText = "position:fixed;inset:0;overflow:auto;background:#161526;pointer-events:auto;z-index:2147483647";
            document.body.appendChild(target);
            new Tab({ target, props: { visible: true, ${tab === "Library/LibraryTab" ? 'teamId: "falcon"' : ""} } });
        }`
    );
    return page.locator("#local-catalog");
}

const when = "2026-12-16T13:00:00.000Z";

test("OR-112 @local Discover keeps only the matching result", async ({ page }, info) => {
    await join(page, roomUrl(info), "Maya");
    const cards = ["Pixel Quiz", "Studio Notes"].map((title, index) => ({
        title,
        subjectId: `page-${index}`,
        listingId: `listing-${index}`,
        kind: "artifact",
        artifactKind: "app",
        shelfId: "games",
        listedAt: when,
        version: 1,
        makerHandle: "sara",
        makerName: "Sara",
        brickName: "Brick",
        starred: false,
    }));
    const searches: string[] = [];
    await page.route("**/artifacts/discover/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith("/shelves")) {
            const shelves = [{ id: "new", slug: "new", label: { en: "New", ar: "الجديد" }, artifactsOnly: false }];
            return route.fulfill({ json: { shelves } });
        }
        if (path.endsWith("/page")) {
            const { shelf, search = "" } = request.postDataJSON() as { shelf: string; search?: string };
            searches.push(search);
            const items =
                shelf === "picks" ? [] : cards.filter((c) => c.title.toLowerCase().includes(search.toLowerCase()));
            return route.fulfill({ json: { items, next: null } });
        }
        return route.fulfill({ json: {} });
    });
    const shelf = await mount(page, "Discover/Discover");
    const results = shelf.getByTestId("discoverCard");
    await expect(results).toHaveCount(2);
    const search = shelf.getByTestId("discoverSearch");
    await search.fill("quiz");
    await search.press("Enter");
    await expect(results).toHaveCount(1);
    await expect(results).toContainText("Pixel Quiz");
    expect(searches).toContain("quiz");
});

test("OR-113 @local Library shows only the selected team's copy after a switch", async ({ page }, info) => {
    await join(page, roomUrl(info), "Noor");
    const teams = [
        { id: "falcon", slug: "falcon", name: "Falcon Studio", members: 4 },
        { id: "dune", slug: "dune", name: "Dune Lab", members: 3 },
    ];
    const you = { add: false, organize: false, manage: false };
    await page.route("**/artifacts/library/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith("/teams")) return route.fulfill({ json: { teams, left: [] } });
        if (path.endsWith("/shelves")) return route.fulfill({ json: { shelves: [], you } });
        if (!path.endsWith("/list")) return route.fulfill({ json: {} });
        const { teamId } = request.postDataJSON() as { teamId: string };
        const team = teams.find((t) => t.id === teamId);
        if (!team) return route.fulfill({ status: 400, json: {} });
        const copy = {
            id: `copy-${teamId}`,
            universeId: teamId,
            title: teamId === "falcon" ? "Launch plan" : "Event notes",
            kind: "markdown",
            makerName: "Brick",
            addedByName: "Sara",
            latestVersion: 1,
            createdAt: when,
            updatedAt: when,
            withdrawn: false,
            shelfIds: [],
        };
        return route.fulfill({ json: { items: [copy], next: null, you } });
    });
    const library = await mount(page, "Library/LibraryTab");
    const switcher = library.getByTestId("libraryTeam");
    const cards = library.getByTestId("libraryRow");
    await expect(switcher).toContainText("Falcon Studio");
    await expect(cards).toContainText("Launch plan");
    await press(page, info, switcher);
    await press(page, info, library.getByRole("button", { name: /Dune Lab/ }));
    await expect(switcher).toContainText("Dune Lab");
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText("Event notes");
    await expect(library.getByText("Launch plan", { exact: true })).toHaveCount(0);
});
