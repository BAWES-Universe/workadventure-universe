import type { Page } from "@playwright/test";
import { expect, isPhone, test } from "../lib/game";
import { editRoom, module, openEditor, rail } from "../lib/me";
import { newArea } from "../lib/me-areas";

/** A warning that stays until it is closed, long enough to fill the card. */
async function warn(page: Page): Promise<void> {
    await module(page, "/src/front/Stores/ErrorStore.ts", (m) =>
        m.warningMessageStore.addWarningMessage(
            "Your change could not be saved, because you are no longer allowed to edit this part of the room. " +
                "Ask the owner of the room to give you access again, then try once more.",
            { stays: true }
        )
    );
    await expect(page.getByTestId("warning-toast")).toBeVisible();
}

// A tap fails when something else lies over the middle of the button, so each tap below proves the button is free.
test("ME-093 @local Phone: a warning while editing leaves the panel's buttons and its own X free", async ({
    page,
}, testInfo) => {
    test.skip(!isPhone(testInfo), "phone only");
    const url = await editRoom(page, testInfo);
    await openEditor(page, testInfo);
    // A narrow phone: less room for the card and the panel's header than the suite's 428.
    await page.setViewportSize({ width: 360, height: 780 });
    await rail(page, "AreaEditor").tap();
    await newArea(page, testInfo, url, "The big quiet meeting corner beside the north window of the second floor");
    await warn(page);

    await page.getByTestId("edit-panel-back").tap();
    await expect(page.getByTestId("area-new")).toBeVisible();
    await rail(page, "EntityEditor").tap();
    await expect(rail(page, "EntityEditor")).toHaveAttribute("aria-pressed", "true");
    await page.locator("#map-editor-right input").first().tap();
    await page.getByTestId("edit-panel-hide").tap();
    await expect(page.getByTestId("edit-panel")).toBeHidden();
    await page.getByTestId("warning-toast-close").tap();
    await expect(page.getByTestId("warning-toast")).toBeHidden();
});
