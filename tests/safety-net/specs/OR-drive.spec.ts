import type { Locator } from "@playwright/test";
import { expect, isPhone, press, test, withFrontModule } from "../lib/game";

test("OR-114 @local Open Drive, check available space and return to recent pages", async ({ player }, info) => {
    // Use the app's actual window and parser. Only the backing list and matching results are local data.
    await withFrontModule(
        player,
        "src/front/external-modules/bots/services/BotApiService.ts",
        `({ botApiService }) => {
            const recent = ["Garden plan", "Trip notes"].map((name, index) => ({
                type: "page", name, id: "page-" + index, botId: "sample", at: Date.now()
            }));
            botApiService.getDriveClearable = async () => ({ trash: {}, copies: {} });
            botApiService.getDrive = async (query) => query === undefined
                ? { used: 0, bricks: [{ id: "sample", name: "Brick", bytes: 0 }], recent }
                : { found: recent.filter(item => item.name.includes(query)) };
        }`
    );
    await withFrontModule(player, "src/front/Chat/Bricks/Drive/openDrive.ts", "({ openDrive }) => openDrive()");
    const home = player.getByTestId("driveHome");
    const recent = home.getByTestId("driveRecent");
    await checkSearch(home, isPhone(info));
    await press(player, info, home.getByTestId("driveFreeUp"));
    await expect(player.getByTestId("driveNothing")).toBeVisible();
    await press(player, info, player.getByTestId("driveBack"));
    await expect(recent).toHaveCount(2);
    await expect(home).toContainText("Garden plan");
});

// The current phone layout offers search. The wider Drive shows the recent pages directly.
async function checkSearch(home: Locator, phone: boolean) {
    const search = home.getByTestId("driveSearch");
    const recent = home.getByTestId("driveRecent");
    await expect(recent).toHaveCount(2);
    if (phone) {
        await search.fill("Garden");
        await expect(home.getByTestId("driveFound")).toHaveCount(1);
        await expect(home.getByTestId("driveFound")).toContainText("Garden plan");
        await expect(home).not.toContainText("Trip notes");
        await search.fill("Missing");
        await expect(home.getByTestId("driveNothingFound")).toBeVisible();
        await search.clear();
        await expect(recent).toHaveCount(2);
        await expect(home).toContainText("Trip notes");
    } else {
        await expect(search).toBeHidden();
    }
}
