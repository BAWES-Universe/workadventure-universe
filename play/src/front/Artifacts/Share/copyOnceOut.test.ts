// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyOnceOut } from "./copyOnceOut";

const written: string[] = [];
/** A clipboard that takes text it is still waiting for, as Safari's and Chrome's do. */
function clipboard() {
    vi.stubGlobal(
        "ClipboardItem",
        class {
            constructor(readonly items: Record<string, Promise<Blob>>) {}
        }
    );
    const write = vi.fn(async ([item]: { items: Record<string, Promise<Blob>> }[]) => {
        const blob = await item.items["text/plain"];
        written.push(
            await new Promise<string>((resolve) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as string);
                reader.readAsText(blob);
            })
        );
    });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
    return write;
}

afterEach(() => {
    written.length = 0;
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "clipboard");
});

describe("a copy asked for in the tap, given its link later", () => {
    it("starts at once and puts the link on the clipboard once the page is out", async () => {
        const write = clipboard();
        const settle = copyOnceOut("https://orbit.test/a/summer");
        expect(write).toHaveBeenCalledOnce();
        expect(written).toEqual([]);
        await expect(settle(true)).resolves.toBe(true);
        expect(written).toEqual(["https://orbit.test/a/summer"]);
    });

    it("copies nothing when the page did not go out", async () => {
        clipboard();
        await expect(copyOnceOut("https://orbit.test/a/summer")(false)).resolves.toBe(false);
        expect(written).toEqual([]);
    });

    it("says to copy the usual way where the clipboard cannot wait", async () => {
        await expect(copyOnceOut("https://orbit.test/a/summer")(true)).resolves.toBe(false);
    });
});
