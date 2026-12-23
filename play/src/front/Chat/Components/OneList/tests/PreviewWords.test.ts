import { afterEach, describe, expect, it } from "vitest";
import PreviewWords from "../../PreviewWords.svelte";

describe("the latest words of a chat, on one line of a list", () => {
    const target = document.createElement("div");
    let line: PreviewWords | undefined;
    const show = (props: { who?: string; words: string }) => {
        line = new PreviewWords({ target, props: { ...props, testId: "line" } });
        return target.querySelector<HTMLElement>('[data-testid="line"]');
    };

    afterEach(() => line?.$destroy());

    it("says who wrote them first", () => {
        expect(show({ who: "Sara", words: "See you at six" })?.textContent).toBe("Sara: See you at six");
    });

    it("says the words alone when the row already names who wrote them", () => {
        expect(show({ words: "See you at six" })?.textContent).toBe("See you at six");
    });

    it("keeps the words in their own direction, apart from the name", () => {
        const words = show({ who: "أنت", words: "See you at six" })?.lastElementChild;
        expect(words?.getAttribute("dir")).toBe("auto");
        expect(words?.textContent?.trim()).toBe("See you at six");
    });
});
