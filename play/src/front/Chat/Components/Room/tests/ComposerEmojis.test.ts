import { afterEach, describe, expect, it } from "vitest";
import { composerWords, drawComposerEmojis } from "../ComposerEmojis";

const pictureFor = (name: string) => (name === "karak" ? "https://orbit.test/karak.png" : undefined);

function box(html: string): HTMLElement {
    const element = document.body.appendChild(document.createElement("div"));
    element.innerHTML = html;
    return element;
}

function cursorAt(node: Node, offset: number): Range {
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    return range;
}

/** What is left of the cursor, as words. */
function wordsBeforeCursor(element: HTMLElement): string {
    const selected = window.getSelection()?.getRangeAt(0) as Range;
    const before = document.createRange();
    before.setStart(element, 0);
    before.setEnd(selected.startContainer, selected.startOffset);
    const part = document.createElement("div");
    part.append(before.cloneContents());
    return composerWords(part);
}

afterEach(() => document.body.replaceChildren());

describe("the universe's own emojis in the message box", () => {
    it("are drawn as pictures, and read and kept as the words typed", () => {
        const element = box("tea :karak: and :nothing: <br>:karak::karak:");
        const typed = element.innerHTML;
        drawComposerEmojis(element, pictureFor);
        expect(element.querySelectorAll("img")).toHaveLength(3);
        expect(element.querySelector("img")?.getAttribute("alt")).toBe(":karak:");
        expect(element.textContent).toBe("tea  and :nothing: ");
        expect(composerWords(element)).toBe(typed);
        // Drawing again changes nothing
        drawComposerEmojis(element, pictureFor);
        expect(element.querySelectorAll("img")).toHaveLength(3);
    });

    it("are followed by an ordinary space where words go on", () => {
        const element = box(":karak:&nbsp;at six :karak:&nbsp;");
        drawComposerEmojis(element, pictureFor);
        expect(composerWords(element)).toBe(":karak: at six :karak:&nbsp;");
    });

    it("leave the cursor after the emoji just typed", () => {
        const element = box("tea :karak:");
        cursorAt(element.firstChild as Node, "tea :karak:".length);
        drawComposerEmojis(element, pictureFor);
        expect(wordsBeforeCursor(element)).toBe("tea :karak:");
    });

    it("leave the cursor where it was in the words around", () => {
        const element = box(":karak: and :karak: now");
        cursorAt(element.firstChild as Node, ":karak: an".length);
        drawComposerEmojis(element, pictureFor);
        expect(wordsBeforeCursor(element)).toBe(":karak: an");
    });

    it("keep a kept cursor after an emoji put at it", () => {
        const element = box("");
        const words = [document.createTextNode("one "), document.createTextNode(" two")];
        const emoji = document.createTextNode(":karak:");
        element.append(words[0], emoji, words[1]);
        const kept = document.createRange();
        kept.setStart(element, 2);
        kept.collapse(true);
        window.getSelection()?.removeAllRanges();
        drawComposerEmojis(element, pictureFor, [kept]);
        const after = document.createRange();
        after.setStart(element, 0);
        after.setEnd(kept.startContainer, kept.startOffset);
        const part = document.createElement("div");
        part.append(after.cloneContents());
        expect(composerWords(part)).toBe("one :karak:");
    });
});
