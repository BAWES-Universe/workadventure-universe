import type { Page } from "@playwright/test";
import { test, expect, roomUrl, isPhone, inRoom, join, newPlayer } from "../lib/game";
import { expectInBubble, position, tapOrClick, teleport } from "../lib/av";
import {
    activeTiles,
    blockMedia,
    builderSelection,
    cameraHeading,
    canvasPicture,
    deviceSelect,
    deviceShown,
    checkedTile,
    nameInput,
    openCameraScreen,
    openDeviceList,
    openMenu,
    profileMenu,
    openNameScreen,
    openReadyPage,
    openWokaBuilder,
    openWokaPicker,
    pickOtherDevice,
    playedSounds,
    readyHeading,
    recordSounds,
    savedAvatar,
    serveManyCollections,
    swipe,
    wokaTiles,
} from "../lib/jn";

const avatars = (page: Page) => page.getByTestId("firstAvatar");
const wornAvatar = (page: Page) => page.locator('[data-testid="firstAvatar"][aria-checked="true"]');
const next = (page: Page) => page.getByTestId("firstNext");

test.describe("Join: name and avatar", () => {
    test("JN-001 Desktop: one page, with you in the room beside it", async ({ page }, testInfo) => {
        test.skip(isPhone(testInfo), "desktop only");
        await openNameScreen(page, roomUrl(testInfo));
        await expect(page.getByRole("heading", { name: "What should people call you?" })).toBeVisible();
        await expect(nameInput(page)).toBeFocused();
        await expect(nameInput(page)).toHaveAttribute("placeholder", "Your name");
        await expect(page.locator(".name-count")).toHaveText("0/32");
        await expect(page.getByTestId("roomPicture").first()).toBeVisible();
        await expect(next(page)).toHaveText("Next: camera and microphone");
        // The first page of a visit: there is nothing to go back to.
        await expect(page.getByTestId("homeSheetBack")).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(nameInput(page)).toBeVisible();
        const box = await page.getByRole("dialog").boundingBox();
        expect(box).not.toBeNull();
        if (!box) return;
        expect(Math.abs(box.x + box.width / 2 - 720)).toBeLessThan(4);
        expect(Math.abs(box.y + box.height / 2 - 450)).toBeLessThan(10);
        expect(Math.round(box.width)).toBe(920);
    });

    test("JN-002 Phone: the whole screen, with Next in reach and no keyboard over it", async ({ page }, testInfo) => {
        test.skip(!isPhone(testInfo), "phone only");
        await openNameScreen(page, roomUrl(testInfo));
        await expect(page.getByRole("heading", { name: "What should people call you?" })).toBeVisible();
        await expect(page.locator(".name-count")).toHaveText("0/32");
        await expect(nameInput(page)).not.toBeFocused();
        await expect(page.getByTestId("roomPicture").first()).toBeVisible();
        await expect(next(page)).toBeInViewport({ ratio: 1 });
        const box = await next(page).boundingBox();
        expect(box?.width).toBeGreaterThan(428 - 2 * 24);
    });

    test("JN-003 Counter follows typing and Enter goes on to the camera", async ({ page }, testInfo) => {
        await openNameScreen(page, roomUrl(testInfo));
        await nameInput(page).pressSequentially("Alice");
        await expect(page.locator(".name-count")).toHaveText("5/32");
        await nameInput(page).press("Enter");
        await expect(readyHeading(page)).toBeVisible();
    });

    test("JN-004 Nobody goes on without a name", async ({ page }, testInfo) => {
        await openNameScreen(page, roomUrl(testInfo));
        await expect(next(page)).toBeDisabled();
        await nameInput(page).pressSequentially("B");
        await expect(next(page)).toBeEnabled();
        await nameInput(page).fill("   ");
        await expect(next(page)).toBeDisabled();
        await nameInput(page).press("Enter");
        await expect(nameInput(page)).toBeVisible();
    });

    test("JN-005 Name stops at 32 characters", async ({ page }, testInfo) => {
        await openNameScreen(page, roomUrl(testInfo));
        await expect(nameInput(page)).toHaveAttribute("maxlength", "32");
        await nameInput(page).pressSequentially("abcdefghij".repeat(4));
        await expect(nameInput(page)).toHaveValue("abcdefghij".repeat(4).slice(0, 32));
        await expect(page.locator(".name-count")).toHaveText("32/32");
    });

    test("JN-099 An avatar is on from the start; another one is a tap, the arrows or Surprise me", async ({
        page,
    }, testInfo) => {
        await openNameScreen(page, roomUrl(testInfo));
        await expect(avatars(page)).toHaveCount(7);
        await expect(wornAvatar(page)).toHaveCount(1);
        const you = page.locator(".us canvas").first();
        const before = await canvasPicture(you);
        await avatars(page).nth(2).click();
        await expect(avatars(page).nth(2)).toHaveAttribute("aria-checked", "true");
        await expect.poll(() => canvasPicture(you), { message: "you in the room wear it" }).not.toBe(before);
        await page.keyboard.press("ArrowRight");
        await expect(avatars(page).nth(3)).toHaveAttribute("aria-checked", "true");
        const picked = await canvasPicture(you);
        await page.getByTestId("firstSurprise").click();
        await expect(wornAvatar(page)).toHaveCount(1);
        await expect.poll(() => canvasPicture(you), { message: "Surprise me picks another one" }).not.toBe(picked);
    });

    test("JN-100 See all, build your own, and back on the first page wearing it", async ({ page }, testInfo) => {
        await openNameScreen(page, roomUrl(testInfo));
        await nameInput(page).fill("Alice");
        await page.getByTestId("firstAvatars").click();
        await page.getByTestId("avatarTile").nth(4).click();
        await page.getByTestId("looksSave").click();
        await expect(nameInput(page)).toHaveValue("Alice");
        await expect(wornAvatar(page)).toHaveCount(1);
        const whole = await savedAvatar(page);
        expect(whole).toHaveLength(1);
        await page.getByTestId("firstAvatars").click();
        await page.getByTestId("avatarBuild").click();
        await page.getByTestId("avatarPart-hair").click();
        await page.getByTestId("looksSave").click();
        await expect(nameInput(page)).toBeVisible();
        await expect.poll(async () => (await savedAvatar(page))?.length).toBe(6);
        await next(page).click();
        await expect(readyHeading(page)).toBeVisible();
        expect(await savedAvatar(page)).toHaveLength(6);
    });

    test("JN-015 Avatars that do not load can be tried again in place", async ({ page }, testInfo) => {
        let block = true;
        await page.route("**/woka/list*", (route) => (block ? route.abort() : route.continue()));
        await openNameScreen(page, roomUrl(testInfo));
        await expect(page.getByText("This didn't load.")).toBeVisible();
        await expect(avatars(page)).toHaveCount(0);
        block = false;
        await page.getByTestId("firstRetry").click();
        await expect(avatars(page).first()).toBeVisible();
        await expect(page.getByText("This didn't load.")).toBeHidden();
    });

    test("JN-016 The avatar in the row is the one that is saved", async ({ page }, testInfo) => {
        await openNameScreen(page, roomUrl(testInfo));
        await nameInput(page).fill("Alice");
        await avatars(page).nth(4).click();
        const you = await canvasPicture(page.locator(".us canvas").first());
        await next(page).click();
        await expect(readyHeading(page)).toBeVisible();
        expect(await savedAvatar(page)).toHaveLength(1);
        // Back shows the same one, with the name still there.
        await page.getByTestId("homeSheetBack").click();
        await expect(nameInput(page)).toHaveValue("Alice");
        await expect.poll(() => canvasPicture(page.locator(".us canvas").first())).toBe(you);
    });

    test("JN-101 Next pressed before the avatars are there waits for them", async ({ page }, testInfo) => {
        let answer = () => {};
        const held = new Promise<void>((resolve) => (answer = resolve));
        await page.route("**/woka/list*", async (route) => {
            await held;
            await route.continue();
        });
        await openNameScreen(page, roomUrl(testInfo));
        await nameInput(page).fill("Alice");
        await next(page).click();
        await expect(next(page)).toHaveAttribute("aria-busy", "true");
        await expect(avatars(page)).toHaveCount(0);
        answer();
        await expect(readyHeading(page)).toBeVisible();
        expect(await savedAvatar(page)).toHaveLength(1);
    });
});

// From the profile menu, where guests still have it.
test.describe("WOKA picker", () => {
    test("JN-008 Desktop WOKA picker card", async ({ page }, testInfo) => {
        test.skip(isPhone(testInfo), "desktop only");
        await openWokaPicker(page, roomUrl(testInfo));
        const card = page.locator(".u-join-card");
        const box = await card.boundingBox();
        expect(box).not.toBeNull();
        if (!box) return;
        expect(Math.round(box.width)).toBe(1000);
        expect(Math.round(box.height)).toBe(680);
        await expect(card.getByText("Customize your avatar", { exact: true }).filter({ visible: true })).toHaveCount(1);
        await expect(card.getByRole("button", { name: "Rotate" })).toBeVisible();
        await expect(card.getByRole("button", { name: "Randomize" })).toBeVisible();
        await expect(card.locator("p.u-join-hint")).toContainText("to browse");
        await expect(card.locator("p.u-join-hint")).toContainText("Enter");
        await expect(card.locator("p.u-join-hint")).toContainText("to save");
        await expect(checkedTile(page)).toHaveCount(1);
        await expect(checkedTile(page).locator(".u-join-tile-check")).toBeVisible();
        const columns = await page
            .locator("#woka-grid")
            .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length);
        expect(columns).toBe(6);
        await expect(page.locator("button.wokaBuildButton span:visible")).toHaveText("Build your WOKA");
        await expect(page.locator("button.wokaBuildButton svg")).toBeVisible();
        await expect(page.locator("button.selectCharacterSceneFormSubmit")).toHaveText("Continue");
        // One collection on the local stack: its pill is still there, on, and there is no Recent row (nobody wore a WOKA).
        await expect(page.getByRole("tab")).toHaveCount(1);
        await expect(page.getByRole("tab").first()).toHaveAttribute("aria-selected", "true");
        await expect(page.locator(".woka-recent-row")).toHaveCount(0);
        const tile = wokaTiles(page).first().locator("canvas");
        // Khalid 10-06 (dev findings, item 21): the preview no longer turns on its own, only when you press Rotate.
        // (The row still describes the old 2.4 s loop.) Wait two turns' worth, then check nothing moved.
        const before = await canvasPicture(tile);
        await page.waitForTimeout(5_000);
        expect(await canvasPicture(tile), "tiles must not turn on their own").toBe(before);
        await card.getByRole("button", { name: "Rotate" }).click();
        await expect.poll(() => canvasPicture(tile), { message: "Rotate turns the tiles" }).not.toBe(before);
    });

    test("JN-008 JN-013 Collection pills with counts, switching and the More arrow", async ({ page }, testInfo) => {
        await openWokaPicker(page, roomUrl(testInfo), "Alice", serveManyCollections);
        const tabs = page.getByRole("tab");
        await expect(tabs).toHaveCount(9);
        await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
        await expect(tabs.first().locator("b.woka-count")).toHaveText(String(await wokaTiles(page).count()));
        await expect(tabs.nth(1).locator("b.woka-count")).toHaveText("3");
        await activeTiles(page).evaluate((node) => (node.scrollTop = node.scrollHeight));
        await expect.poll(() => activeTiles(page).evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
        await tabs.nth(1).click();
        await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
        await expect(tabs.first()).toHaveAttribute("aria-selected", "false");
        await expect(wokaTiles(page)).toHaveCount(3);
        await expect(wokaTiles(page).first()).toHaveAttribute("id", /^woka-copy-1-/);
        await expect.poll(() => activeTiles(page).evaluate((node) => node.scrollTop)).toBe(0);
        const more = page.getByRole("button", { name: "More" });
        await expect(more).toBeVisible();
        await expect(page.locator(".woka-pills-more")).toHaveCount(1);
        const pills = page.locator(".woka-pills");
        const scrollBefore = await pills.evaluate((node) => node.scrollLeft);
        await more.click();
        await expect.poll(() => pills.evaluate((node) => node.scrollLeft)).toBeGreaterThan(scrollBefore);
    });

    test("JN-009 Phone WOKA picker card", async ({ page }, testInfo) => {
        test.skip(!isPhone(testInfo), "phone only");
        await openWokaPicker(page, roomUrl(testInfo));
        await expect(page.getByRole("heading", { name: "Pick your WOKA" }).first()).toBeVisible();
        await expect(page.getByText("Customize your avatar", { exact: true }).first()).toBeVisible();
        const card = await page.locator(".u-join-card").boundingBox();
        expect(card).not.toBeNull();
        if (!card) return;
        expect(Math.round(card.x)).toBe(0);
        expect(Math.round(card.width)).toBe(428);
        const columns = await page
            .locator("#woka-grid")
            .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length);
        expect(columns).toBe(4);
        await expect(page.locator("button.wokaBuildButton span:visible")).toHaveText("Build");
        await expect(page.locator("button.wokaBuildButton").getByText("Build your WOKA")).toBeHidden();
        await expect(page.locator("button.selectCharacterSceneFormSubmit")).toHaveText("Continue");
        await expect(page.locator(".u-join-card p.u-join-hint")).toBeHidden();
        await expect(page.getByRole("button", { name: "Rotate" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Randomize" })).toBeVisible();
    });

    test("JN-009 Phone swipe changes the collection", async ({ page }, testInfo) => {
        test.skip(!isPhone(testInfo), "phone only");
        await openWokaPicker(page, roomUrl(testInfo), "Alice", serveManyCollections);
        await expect(page.locator(".woka-swipe-hint")).toHaveText("swipe for the next collection");
        const hintTop = () => page.locator(".woka-swipe-hint").evaluate((node) => node.getBoundingClientRect().top);
        const longTop = await hintTop();
        const tabs = page.getByRole("tab");
        await swipe(activeTiles(page), -120);
        await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
        // The next collection has 3 Wokas: the hint stays just above the buttons, it does not move up with the tiles
        expect(Math.abs((await hintTop()) - longTop)).toBeLessThanOrEqual(1);
        await swipe(activeTiles(page), 120);
        await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
        await swipe(activeTiles(page), -40);
        await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
        // The short swipe still slides the page back for a moment; a new swipe is ignored until that is over
        await expect(page.locator(".woka-pages")).not.toHaveClass(/woka-pages-sliding/);
        // Not only on the tiles: a swipe on the hint under them (the empty space) counts too
        await swipe(page.locator(".woka-swipe-hint"), -120);
        await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    });

    test("JN-010 Picking a tile, arrow keys and Enter", async ({ page }, testInfo) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await openWokaPicker(page, roomUrl(testInfo));
        const preview = page.locator(".woka-spot canvas");
        await expect(checkedTile(page)).toHaveId(`woka-${(await savedAvatar(page))?.[0]}`);
        await wokaTiles(page).first().click();
        const previewBefore = await canvasPicture(preview);
        await wokaTiles(page).nth(2).click();
        await expect(wokaTiles(page).nth(2)).toHaveAttribute("aria-checked", "true");
        await expect(wokaTiles(page).nth(2).locator(".u-join-tile-check")).toBeVisible();
        await expect(checkedTile(page)).toHaveCount(1);
        await expect
            .poll(() => canvasPicture(preview), { message: "preview shows the picked WOKA" })
            .not.toBe(previewBefore);
        if (isPhone(testInfo)) return;
        await page.keyboard.press("ArrowRight");
        await expect(wokaTiles(page).nth(3)).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("ArrowDown");
        await expect(wokaTiles(page).nth(9)).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("ArrowUp");
        await expect(wokaTiles(page).nth(3)).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("ArrowLeft");
        await expect(wokaTiles(page).nth(2)).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("Enter");
        await inRoom(page);
    });

    test("JN-011 Rotate turns the tiles a quarter and stops the automatic turning", async ({ page }, testInfo) => {
        await openWokaPicker(page, roomUrl(testInfo));
        const tile = wokaTiles(page).first().locator("canvas");
        const rotate = page.getByRole("button", { name: "Rotate" });
        await rotate.click();
        const pictures = [await canvasPicture(tile)];
        for (let i = 1; i <= 4; i++) {
            await rotate.click();
            if (i < 4) {
                await expect.poll(() => canvasPicture(tile)).not.toBe(pictures[i - 1]);
                pictures.push(await canvasPicture(tile));
            }
        }
        expect(new Set(pictures).size).toBe(4);
        await expect
            .poll(() => canvasPicture(tile), { message: "four turns come back to the start" })
            .toBe(pictures[0]);
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await page.waitForTimeout(3_000);
        expect(await canvasPicture(tile), "no automatic turn after Rotate").toBe(pictures[0]);
    });

    test("JN-012 Randomize picks a WOKA from any collection", async ({ page }, testInfo) => {
        await openWokaPicker(page, roomUrl(testInfo), "Alice", serveManyCollections);
        const randomize = page.getByRole("button", { name: "Randomize" });
        const tabs = page.getByRole("tab");
        const seenTabs = new Set<string>();
        const seenTiles = new Set<string>();
        for (let i = 0; i < 12; i++) {
            await randomize.click();
            await expect(checkedTile(page)).toHaveCount(1);
            await expect(checkedTile(page)).toBeInViewport();
            seenTiles.add((await checkedTile(page).getAttribute("id")) ?? "");
            seenTabs.add((await page.locator("[role=tab][aria-selected=true]").innerText()).trim());
        }
        await expect(tabs.first()).toBeVisible();
        expect(seenTiles.size).toBeGreaterThan(1);
        expect(seenTabs.size, "the active pill follows the random pick").toBeGreaterThan(0);
        const active = page.locator("[role=tab][aria-selected=true]");
        const activeIndex = await tabs.evaluateAll((all) =>
            all.findIndex((t) => t.getAttribute("aria-selected") === "true")
        );
        const id = (await checkedTile(page).getAttribute("id")) ?? "";
        if (activeIndex === 0) expect(id).not.toMatch(/^woka-copy-[1-8]-/);
        else expect(id).toMatch(new RegExp(`^woka-copy-${activeIndex}-`));
        await expect(active).toHaveCount(1);
    });

    test("JN-014 Long tile list fills the space down to the hint, with a fade and scroll bar", async ({
        page,
    }, testInfo) => {
        await openWokaBuilder(page, roomUrl(testInfo));
        await page.getByRole("tab", { name: "Hair" }).click();
        await expect(wokaTiles(page)).toHaveCount(74);
        const box = page.locator(".woka-tiles");
        await expect(box).toHaveClass(/woka-tiles-more/);
        await expect(page.locator(".woka-scrollbar")).toBeVisible();
        // No empty band under the tiles: the box, then the hint on a phone, reach the bottom of the area above the buttons
        const gap = await box.evaluate((node) => {
            const hint = document.querySelector<HTMLElement>(".woka-swipe-hint");
            const area = node.closest(".woka-swipe-area") as HTMLElement;
            const last = hint && hint.offsetHeight > 0 ? hint : node;
            return Math.abs(area.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom);
        });
        expect(gap).toBeLessThanOrEqual(1);
        await activeTiles(page).evaluate((node) => (node.scrollTop = node.scrollHeight));
        await expect(box).not.toHaveClass(/woka-tiles-more/);
        await expect(wokaTiles(page).last()).toBeInViewport();
    });
});

test.describe("Build your WOKA", () => {
    test("JN-017 Build your WOKA card", async ({ page }, testInfo) => {
        await openWokaBuilder(page, roomUrl(testInfo));
        const card = page.locator(".u-join-card");
        await expect(card.getByText("Build your WOKA", { exact: true }).filter({ visible: true })).toHaveCount(1);
        await expect(page.getByRole("heading", { name: "Make it yours" }).first()).toBeVisible();
        await expect(page.getByRole("tab")).toHaveText(["Body", "Eyes", "Hair", "Clothes", "Hat", "Accessory"]);
        for (const tab of await page.getByRole("tab").all()) await expect(tab.locator("svg")).toHaveCount(1);
        await expect(page.getByRole("tab", { name: "Body" })).toHaveAttribute("aria-selected", "true");
        // Khalid 10-06 (dev findings, item 21): this button is not a "Back", Build and the ready-made picker are two
        // modes. The build relabels it "Ready-made WOKAs" (phone: "Ready-made"), with a grid icon. The row still says "Back".
        await expect(page.locator("button.wokaBuildBack span:visible")).toHaveText(
            isPhone(testInfo) ? "Ready-made" : "Ready-made WOKAs"
        );
        await expect(page.locator("button.wokaBuildBack svg")).toBeVisible();
        await expect(page.locator("button.selectCharacterSceneFormSubmit")).toHaveText("Finish");
        if (!isPhone(testInfo)) {
            await expect(card.locator("p.u-join-hint")).toContainText("Part 1 of 6");
            await expect(card.locator("p.u-join-hint")).toContainText("next part");
        }
    });

    test("JN-018 Picking a part changes only that part; Enter walks the parts and saves", async ({
        page,
    }, testInfo) => {
        await openWokaBuilder(page, roomUrl(testInfo));
        const before = await builderSelection(page);
        await page.getByRole("tab", { name: "Hair" }).click();
        const hairTile = wokaTiles(page).nth(5);
        await hairTile.click();
        await expect(hairTile).toHaveAttribute("aria-checked", "true");
        const hairId = (await hairTile.getAttribute("id")) ?? "";
        expect(hairId).not.toBe(before.Hair);
        const after = await builderSelection(page);
        expect(after).toEqual({ ...before, Hair: hairId });
        if (isPhone(testInfo)) return;
        await page.getByRole("tab", { name: "Hair" }).click();
        await page.keyboard.press("ArrowRight");
        await expect(wokaTiles(page).nth(6)).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("ArrowDown");
        await expect(wokaTiles(page).nth(12)).toHaveAttribute("aria-checked", "true");
        await wokaTiles(page).nth(4).click();
        await expect(wokaTiles(page).nth(4)).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("Enter");
        await expect(page.getByRole("tab", { name: "Clothes" })).toHaveAttribute("aria-selected", "true");
        await page.keyboard.press("Enter");
        await expect(page.getByRole("tab", { name: "Hat" })).toHaveAttribute("aria-selected", "true");
        await page.keyboard.press("Enter");
        await expect(page.getByRole("tab", { name: "Accessory" })).toHaveAttribute("aria-selected", "true");
        await expect(page.locator(".u-join-card p.u-join-hint")).toContainText("Part 6 of 6");
        await page.keyboard.press("Enter");
        await inRoom(page);
        const saved: string[] = await page.evaluate(() =>
            JSON.parse(localStorage.getItem("characterTextures") ?? "[]")
        );
        expect(saved).toHaveLength(6);
    });

    test("JN-019 Build: Randomize changes the parts, Rotate turns the tiles", async ({ page }, testInfo) => {
        await openWokaBuilder(page, roomUrl(testInfo));
        const before = await builderSelection(page);
        await page.getByRole("button", { name: "Randomize" }).click();
        const after = await builderSelection(page);
        const changed = Object.keys(before).filter((part) => before[part] !== after[part]);
        expect(changed.length).toBeGreaterThanOrEqual(3);
        const tile = wokaTiles(page).first().locator("canvas");
        await page.getByRole("button", { name: "Rotate" }).click();
        const turned = await canvasPicture(tile);
        await page.getByRole("button", { name: "Rotate" }).click();
        await expect.poll(() => canvasPicture(tile)).not.toBe(turned);
    });

    test("JN-020 Phone: swiping the tiles opens the next part", async ({ page }, testInfo) => {
        test.skip(!isPhone(testInfo), "phone only");
        await openWokaBuilder(page, roomUrl(testInfo));
        await expect(page.locator(".woka-swipe-hint")).toHaveText("swipe for the next part");
        await swipe(activeTiles(page), -120);
        await expect(page.getByRole("tab", { name: "Eyes" })).toHaveAttribute("aria-selected", "true");
        const pills = page.locator(".woka-pills");
        const overflows = await pills.evaluate((node) => node.scrollWidth > node.clientWidth + 2);
        expect(overflows, "six parts do not fit across a phone").toBe(true);
        await expect(page.locator(".woka-pills-more")).toHaveCount(1);
        await expect(page.getByRole("button", { name: "More" })).toBeVisible();
    });

    test("JN-021 Back and Esc return to the picker with nothing saved", async ({ page }, testInfo) => {
        await openWokaPicker(page, roomUrl(testInfo));
        const picked = (await checkedTile(page).getAttribute("id")) ?? "";
        const worn = await savedAvatar(page);
        await page.locator("button.wokaBuildButton").click();
        await expect(page.getByRole("heading", { name: "Make it yours" }).first()).toBeVisible();
        await page.getByRole("tab", { name: "Hair" }).click();
        await wokaTiles(page).nth(3).click();
        await page.locator("button.wokaBuildBack").click();
        await expect(page.getByRole("heading", { name: "Pick your WOKA" }).first()).toBeVisible();
        await expect(checkedTile(page)).toHaveId(picked);
        expect(await savedAvatar(page)).toEqual(worn);
        await page.locator("button.wokaBuildButton").click();
        await expect(page.getByRole("heading", { name: "Make it yours" }).first()).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("heading", { name: "Pick your WOKA" }).first()).toBeVisible();
        expect(await savedAvatar(page)).toEqual(worn);
    });

    test("JN-022 Finish saves the layered WOKA; Customize reopens on Build your WOKA", async ({ page }, testInfo) => {
        await openWokaBuilder(page, roomUrl(testInfo));
        await page.getByRole("tab", { name: "Hair" }).click();
        await wokaTiles(page).nth(7).click();
        const hairId = (await wokaTiles(page).nth(7).getAttribute("id")) ?? "";
        await page.locator("button.selectCharacterSceneFormSubmit").click();
        await inRoom(page);
        const saved: string[] = await page.evaluate(() =>
            JSON.parse(localStorage.getItem("characterTextures") ?? "[]")
        );
        expect(saved).toHaveLength(6);
        await openMenu(page);
        await profileMenu(page).getByRole("button", { name: "Customize your avatar" }).click();
        await expect(page.getByRole("heading", { name: "Make it yours" }).first()).toBeVisible();
        await page.getByRole("tab", { name: "Hair" }).click();
        await expect(checkedTile(page)).toHaveId(hairId);
    });
});

test.describe("Camera and microphone screen", () => {
    test("JN-023 Desktop camera screen", async ({ page }, testInfo) => {
        test.skip(isPhone(testInfo), "desktop only");
        await openCameraScreen(page, roomUrl(testInfo));
        await expect(page.getByText("Before you join", { exact: true })).toBeVisible();
        await expect(page.getByText("Pick your devices, then check how you look and sound.")).toBeVisible();
        const video = page.locator("video.myCamVideoSetup");
        await expect(video).toBeVisible();
        await expect(video).toHaveClass(/scale-x-\[-1\]/);
        await expect(page.locator(".camera-name-chip")).toHaveText("Alice");
        await expect(page.getByRole("switch", { name: "Camera" })).toHaveAttribute("aria-checked", "true");
        await expect(page.getByRole("switch", { name: "Microphone" })).toHaveAttribute("aria-checked", "true");
        await expect(page.locator(".device-state")).toHaveText(["On", "On"]);
        await expect(deviceSelect(page, "Camera")).toBeEnabled();
        await expect(deviceSelect(page, "Microphone")).toBeEnabled();
        await expect(page.locator(".horizontal-sound-meter > div")).toHaveCount(30);
        await expect(page.getByText("Say something: the bars should move.")).toBeVisible();
        await expect(deviceSelect(page, "Speaker")).toBeVisible();
        await expect(page.getByRole("button", { name: "Play a test sound" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
        await expect(page.locator("button.enableCameraSceneBack")).toHaveCount(1);
    });

    test("JN-024 Phone camera screen", async ({ page }, testInfo) => {
        test.skip(!isPhone(testInfo), "phone only");
        await openCameraScreen(page, roomUrl(testInfo));
        await expect(page.locator("video.myCamVideoSetup")).toBeVisible();
        await expect(page.getByText("Pick your devices, then check how you look and sound.")).toBeHidden();
        await expect(page.getByText("Say something: the bars should move.")).toBeHidden();
        const preview = await page.locator(".camera-preview").boundingBox();
        const card = await page.locator(".u-join-card").boundingBox();
        const save = page.getByRole("button", { name: "Save", exact: true });
        const saveBox = await save.boundingBox();
        expect(preview && card && saveBox).toBeTruthy();
        if (!preview || !card || !saveBox) return;
        expect(Math.round(card.width)).toBe(428);
        expect(Math.abs(preview.width / preview.height - 4 / 3)).toBeLessThan(0.02);
        expect(saveBox.width).toBeGreaterThan(428 - 2 * 16 - 2);
        await save.scrollIntoViewIfNeeded();
        const footer = await page.locator(".enable-camera-footer").boundingBox();
        expect(footer).not.toBeNull();
        if (footer) expect(saveBox.y).toBeGreaterThan(preview.y + preview.height);
        await expect(page.locator(".enable-camera-footer button[type=submit]")).toBeVisible();
    });

    test("JN-025 Camera switch off and on", async ({ page }, testInfo) => {
        await openCameraScreen(page, roomUrl(testInfo));
        const cameraSwitch = page.getByRole("switch", { name: "Camera" });
        const select = deviceSelect(page, "Camera");
        await expect(page.locator("video.myCamVideoSetup")).toBeVisible();
        await expect(select).toBeEnabled();
        const device = await deviceShown(select).innerText();
        expect(device.trim()).not.toBe("");
        await cameraSwitch.click();
        await expect(cameraSwitch).toHaveAttribute("aria-checked", "false");
        await expect(page.getByText("Camera is off")).toBeVisible();
        await expect(page.getByText("People see your avatar instead.")).toBeVisible();
        await expect(page.locator(".device-state").first()).toHaveText("Off");
        await expect(select).toBeDisabled();
        await expect(page.locator("video.myCamVideoSetup")).toHaveCount(0);
        await cameraSwitch.click();
        await expect(cameraSwitch).toHaveAttribute("aria-checked", "true");
        await expect(page.locator(".device-state").first()).toHaveText("On");
        await expect(page.locator("video.myCamVideoSetup")).toBeVisible();
        await expect(select).toBeEnabled();
        await expect(deviceShown(select)).toHaveText(device);
    });

    test("JN-026 Microphone switch off and on", async ({ page }, testInfo) => {
        await openCameraScreen(page, roomUrl(testInfo));
        const micSwitch = page.getByRole("switch", { name: "Microphone" });
        const select = deviceSelect(page, "Microphone");
        await expect(page.locator(".horizontal-sound-meter")).toBeVisible();
        await micSwitch.click();
        await expect(micSwitch).toHaveAttribute("aria-checked", "false");
        await expect(page.getByText("Microphone is off. Nobody hears you until you turn it on.")).toBeVisible();
        await expect(page.locator(".horizontal-sound-meter")).toHaveCount(0);
        await expect(select).toBeDisabled();
        await expect(page.locator(".device-state").nth(1)).toHaveText("Off");
        await micSwitch.click();
        await expect(micSwitch).toHaveAttribute("aria-checked", "true");
        await expect(page.locator(".horizontal-sound-meter")).toBeVisible();
        await expect(select).toBeEnabled();
    });

    test("JN-027 Chosen microphone is saved as preferred and used", async ({ page }, testInfo) => {
        await openCameraScreen(page, roomUrl(testInfo));
        const select = deviceSelect(page, "Microphone");
        await expect(select).toBeEnabled();
        const preferred = () =>
            page.evaluate(() => Object.entries(localStorage).find(([k]) => /preferredAudioInputDevice/i.test(k))?.[1]);
        await expect(deviceShown(select)).not.toHaveText("No device found");
        const current = (await deviceShown(select).innerText()).trim();
        const list = await openDeviceList(page, select, "Microphone");
        await expect(list.getByRole("option")).toHaveCount(3);
        await expect(list.getByRole("option", { selected: true })).toHaveText(current);
        await page.keyboard.press("Escape");
        await expect(list).toBeHidden();
        const before = await preferred();
        const other = await pickOtherDevice(page, select, "Microphone");
        expect(other).not.toBe(current);
        await expect(deviceShown(select)).toHaveText(other);
        await expect.poll(preferred).not.toBe(before);
        const preferredId = await preferred();
        expect(preferredId).toBeTruthy();
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await inRoom(page);
        // Chromium's fake devices get new ids on every page load, so the next visit itself is a hand check.
        await openMenu(page);
        await profileMenu(page).getByRole("button", { name: "Edit cam / mic" }).click();
        await expect(cameraHeading(page)).toBeVisible();
        await expect(deviceShown(deviceSelect(page, "Microphone"))).toHaveText(other);
        expect(await preferred()).toBe(preferredId);
    });

    test("JN-028 Speaker change and test button play the join chime", async ({ page }, testInfo) => {
        await recordSounds(page);
        await openCameraScreen(page, roomUrl(testInfo));
        const speaker = deviceSelect(page, "Speaker");
        await expect(speaker).toBeVisible();
        // The build plays the game's real bubble sound (webrtc-in-ding.mp3 by default); the 6 Oct fix for issue 24.
        const chimes = async () => (await playedSounds(page)).filter((src) => /webrtc-in-ding\.mp3/.test(src)).length;
        await page.getByRole("button", { name: "Play a test sound" }).click();
        await expect.poll(chimes).toBe(1);
        const other = await pickOtherDevice(page, speaker, "Speaker");
        await expect.poll(chimes).toBe(2);
        await expect(deviceShown(speaker)).toHaveText(other);
    });
});

test.describe("Join: camera and microphone", () => {
    test("JN-029 JN-030 Blocked camera and mic: page texts and the access card", async ({ page }, testInfo) => {
        await blockMedia(page);
        await openReadyPage(page, roomUrl(testInfo));
        const check = page.getByTestId("deviceCheck");
        await expect(check.getByText("Your browser blocked the camera")).toBeVisible();
        await expect(check.getByText("Allow it in the address bar, then try again.")).toBeVisible();
        await expect(
            page.getByText("Your browser blocked the microphone. Allow it in the address bar, then try again.")
        ).toBeVisible();
        const help = page.locator("form.helpCameraSettings");
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await page.waitForTimeout(1_500);
        await expect(help, "the access card does not open by itself here").toHaveCount(0);

        await check.getByRole("button", { name: "How to allow" }).click();
        await expect(help).toBeVisible();
        await expect(help.getByText("Camera / Microphone access needed")).toBeVisible();
        await help.getByRole("button", { name: "Continue without webcam" }).click();
        await expect(help).toHaveCount(0);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const asks = () => page.evaluate(() => (window as any).__jnMediaAsks as number);
        const asked = await asks();
        await check.getByRole("button", { name: "Try again" }).click();
        await expect.poll(asks, { message: "Try again asks the browser again" }).toBeGreaterThan(asked);

        await page.getByTestId("walkInReady").click();
        await inRoom(page);
        await expect(page.getByTestId("camera-button")).toHaveAttribute("data-state", "forbidden");
    });

    test("JN-030 A computer without a camera says so, and walks in", async ({ page }, testInfo) => {
        await page.addInitScript(() => {
            const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = (wanted) =>
                wanted?.video ? Promise.reject(new DOMException("none", "NotFoundError")) : ask(wanted);
        });
        await openReadyPage(page, roomUrl(testInfo));
        await expect(page.getByText("The camera did not open. People see your avatar.")).toBeVisible();
        await page.getByTestId("walkInReady").click();
        await inRoom(page);
        await expect(page.getByTestId("microphone-button")).toHaveAttribute("data-state", "normal");
    });
});

test.describe("Join: enter room", () => {
    test("JN-031 Walk in enters the room with mic and camera on", async ({ page }, testInfo) => {
        await openReadyPage(page, roomUrl(testInfo));
        await expect(page.getByTestId("deviceCheck").locator("video")).toBeVisible();
        await page.getByTestId("walkInReady").click();
        await inRoom(page);
        await expect(page.getByTestId("microphone-button")).toHaveAttribute("data-state", "normal");
        await expect(page.getByTestId("camera-button")).toHaveAttribute("data-state", "normal");
    });

    test("JN-032 Camera off before walking in: bar matches, and one press turns it on", async ({ page }, testInfo) => {
        await openReadyPage(page, roomUrl(testInfo));
        await page.getByTestId("checkCamera").click();
        await expect(page.getByText("Camera off. People see your avatar.")).toBeVisible();
        await page.getByTestId("walkInReady").click();
        await inRoom(page);
        await expect(page.getByTestId("camera-button")).toHaveAttribute("data-state", "forbidden");
        await expect(page.getByTestId("microphone-button")).toHaveAttribute("data-state", "normal");
        // They turned it off themselves, on a page that said what that means: no card asks for it again.
        const help = page.locator("form.helpCameraSettings");
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await page.waitForTimeout(2_000);
        await expect(help).toHaveCount(0);
        await page.getByTestId("camera-button").click();
        await expect(page.getByTestId("camera-button")).toHaveAttribute("data-state", "normal");
        await expect(help).toHaveCount(0);
    });

    test("JN-033 Camera blocked when entering the room shows the access card", async ({ page }, testInfo) => {
        await blockMedia(page, true);
        await join(page, roomUrl(testInfo), "Alice");
        await page.evaluate(() => sessionStorage.setItem("jn-block-media", "1"));
        await page.reload();
        await inRoom(page);
        const help = page.locator("form.helpCameraSettings");
        await expect(help).toBeVisible();
        await help.getByRole("button", { name: "Continue without webcam" }).click();
        await expect(help).toHaveCount(0);
    });

    test("JN-034 Return visit goes straight into the room", async ({ page }, testInfo) => {
        await join(page, roomUrl(testInfo), "Alice");
        await page.addInitScript(() => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const w = window as any;
            w.__jnSawJoinScreen = false;
            new MutationObserver(() => {
                if (document.querySelector("[data-testid=loginSceneNameInput], [data-testid=walkInReady]"))
                    w.__jnSawJoinScreen = true;
            }).observe(document, { childList: true, subtree: true });
        });
        await page.reload();
        await expect(page.getByTestId("microphone-button")).toBeVisible({ timeout: 120_000 });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect(await page.evaluate(() => (window as any).__jnSawJoinScreen)).toBe(false);
    });
});

test.describe("Join: a link to a place in the room", () => {
    test("JN-102 A guest with an office link lands at the place it names and is heard there", async ({
        page,
        browser,
    }, testInfo) => {
        const url = roomUrl(testInfo);
        const desk = { x: 272, y: 272 };
        const alice = await newPlayer(browser, testInfo, url, "Alice");
        await teleport(alice, desk.x, desk.y);

        // Someone who was never here before, with a link to the spot in front of the desk.
        await join(page, `${url}#moveTo=${desk.x},${desk.y - 32}`, "Gigi");
        await expectInBubble(page, "Alice");
        await expectInBubble(alice, "Gigi");
        const { x, y } = await position(page);
        expect(Math.hypot(x - desk.x, y - desk.y + 32)).toBeLessThan(33);

        // Alice hears Gigi: sound comes out of what her page plays for someone else (her own picture is muted).
        const loudest = () =>
            alice.evaluate(async () => {
                const context = new AudioContext();
                const ears = [...document.querySelectorAll<HTMLMediaElement>("audio, video")].flatMap((player) => {
                    const stream = player.srcObject;
                    if (player.muted || !(stream instanceof MediaStream) || stream.getAudioTracks().length === 0)
                        return [];
                    const ear = context.createAnalyser();
                    context.createMediaStreamSource(stream).connect(ear);
                    return [ear];
                });
                let peak = 0;
                // The fake microphone beeps once a second.
                for (const end = Date.now() + 2500; Date.now() < end; ) {
                    for (const ear of ears) {
                        const wave = new Float32Array(ear.fftSize);
                        ear.getFloatTimeDomainData(wave);
                        peak = Math.max(peak, ...wave.map(Math.abs));
                    }
                    await new Promise((resolve) => setTimeout(resolve, 20));
                }
                await context.close();
                return peak;
            });
        await expect.poll(loudest, { timeout: 30_000 }).toBeGreaterThan(0.01);
        // And with Gigi's microphone off, nothing.
        await tapOrClick(page, testInfo, page.getByTestId("microphone-button"));
        await expect.poll(loudest, { timeout: 30_000 }).toBeLessThan(0.001);
        await alice.context().close();
    });
});

test.describe("Join: errors", () => {
    test("JN-038 Error screens: unsupported URL, missing map, missing resource", async ({ page }, testInfo) => {
        await page.goto("/@/not/supported");
        await expect(page.getByText("Unsupported URL format")).toBeVisible();

        await join(page, roomUrl(testInfo, "does/not/exist.json"), "Alice").catch(() => undefined);
        await expect(page.getByText("An error occurred")).toBeVisible();
        await expect(page.getByText(/Code : /)).toBeVisible();

        await page.goto(roomUrl(testInfo, "tests/MapWithError/error.json"));
        await expect(page.getByText("An error occurred")).toBeVisible({ timeout: 60_000 });
        await expect(page.getByText("NETWORK_ERROR")).toBeVisible();
        await expect(page.getByText("not_exists.png")).toBeVisible();
    });

    test("JN-039 Browser without structuredClone gets the Not Supported page", async ({ page }, testInfo) => {
        await page.addInitScript(() => {
            delete (window as unknown as { structuredClone?: unknown }).structuredClone;
        });
        await page.goto(roomUrl(testInfo));
        await expect(page.locator("h2:has-text('Browser Not Supported')")).toBeVisible({ timeout: 20_000 });
        await expect(page.locator("h2:has-text('Browser Not Supported')")).toContainText("😢");
        await expect(page.getByText("What can you do?")).toBeVisible();
        await expect(page.getByTestId("update-browser-button")).toContainText("Update Browser");
        await expect(page.getByTestId("leave-button")).toContainText("Leave");
        await expect(nameInput(page)).toBeHidden();
        await expect(page.locator("#game")).toBeHidden();
    });
});
