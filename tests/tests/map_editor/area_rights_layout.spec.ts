import { expect, test } from "@playwright/test";
import AreaEditor from "../utils/map-editor/areaEditor";

test("area rights stay usable when a camera tile moves the panel during activation @nomobile", async ({ page }) => {
  // Replay the change in the editor's top inset between pointer down and up.
  await page.setContent(`
    <div data-testid="edit-mode" style="--tiles-clear: 0px">
      <section style="position: absolute; top: calc(var(--tiles-clear) + 64px)">
        <button type="button" data-testid="restrictedRightsPropertyData">Who can enter</button>
        <div hidden>
          <input data-testid="writeTags">
          <input data-testid="readTags">
        </div>
      </section>
    </div>
    <script>
      const row = document.querySelector("button");
      function showTile() {
        document.querySelector("div").style.setProperty("--tiles-clear", "137px");
      }
      row.addEventListener("pointerdown", showTile);
      row.addEventListener("keydown", showTile);
      row.addEventListener("click", () => {
        row.hidden = true;
        row.nextElementSibling.hidden = false;
      });
    </script>
  `);
  await AreaEditor.setAreaRightProperty(page, ["member"], ["admin"]);
  await expect(page.getByTestId("edit-mode")).toHaveCSS("--tiles-clear", "137px");
  await expect(page.getByTestId("writeTags")).toHaveValue("member");
  await expect(page.getByTestId("readTags")).toHaveValue("admin");
});
