import { afterEach, describe, expect, it, vi } from "vitest";
import { tileKeys } from "../../../src/front/Home/tileKeys";

function gridOf(direction: "ltr" | "rtl"): HTMLButtonElement[] {
    const grid = document.createElement("div");
    grid.style.gridTemplateColumns = "50px 50px 50px";
    grid.style.direction = direction;
    const tiles = Array.from({ length: 7 }, () => {
        const tile = document.createElement("button");
        tile.setAttribute("role", "radio");
        tile.scrollIntoView = vi.fn();
        grid.append(tile);
        return tile;
    });
    document.body.append(grid);
    tileKeys(grid);
    return tiles;
}

function press(key: string): void {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

describe("tileKeys", () => {
    afterEach(() => document.body.replaceChildren());

    it("moves over, and up and down a row, and stops at the ends", () => {
        const tiles = gridOf("ltr");
        tiles[0].focus();
        press("ArrowRight");
        expect(document.activeElement).toBe(tiles[1]);
        press("ArrowDown");
        expect(document.activeElement).toBe(tiles[4]);
        press("ArrowDown");
        expect(document.activeElement).toBe(tiles[6]);
        press("ArrowUp");
        press("ArrowUp");
        press("ArrowUp");
        expect(document.activeElement).toBe(tiles[0]);
    });

    it("picks the one it moves to", () => {
        const tiles = gridOf("ltr");
        const picked = vi.fn();
        tiles[1].onclick = picked;
        tiles[0].focus();
        press("ArrowRight");
        expect(picked).toHaveBeenCalledOnce();
    });

    it("follows the reading direction", () => {
        const tiles = gridOf("rtl");
        tiles[0].focus();
        press("ArrowLeft");
        expect(document.activeElement).toBe(tiles[1]);
    });
});
