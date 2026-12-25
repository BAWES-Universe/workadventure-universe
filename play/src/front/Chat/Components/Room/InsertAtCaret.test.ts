import { afterEach, describe, expect, it } from "vitest";
import { cursorToKeep, insertAtCaret } from "./InsertAtCaret";

function box(html: string): HTMLDivElement {
    const element = document.createElement("div");
    element.innerHTML = html;
    document.body.append(element);
    return element;
}

function caretAt(node: Node, start: number, end = start): Range {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return range;
}

afterEach(() => (document.body.innerHTML = ""));

describe("insertAtCaret", () => {
    it("puts the emoji where the cursor was, and the next one after it", () => {
        const input = box("hello world");
        const caret = caretAt(input.firstChild!, 5);
        expect(insertAtCaret(input, caret, "😀")).toBe(true);
        expect(insertAtCaret(input, caret, "🔥")).toBe(true);
        expect(input.textContent).toBe("hello😀🔥 world");
    });

    it("replaces what was selected", () => {
        const input = box("hello world");
        expect(insertAtCaret(input, caretAt(input.firstChild!, 0, 5), "👋")).toBe(true);
        expect(input.textContent).toBe("👋 world");
    });

    it("leaves it to the caller when there is no cursor in the box", () => {
        const input = box("hello");
        const elsewhere = box("other");
        expect(insertAtCaret(input, undefined, "😀")).toBe(false);
        expect(insertAtCaret(input, caretAt(elsewhere.firstChild!, 1), "😀")).toBe(false);
        expect(insertAtCaret(box("<br>"), caretAt(input.firstChild!, 1), "😀")).toBe(false);
        expect(input.textContent).toBe("hello");
    });

    it("does not put it at the front after the box's words were replaced", () => {
        const input = box("a draft put back");
        expect(insertAtCaret(input, caretAt(input, 0), "😀")).toBe(false);
    });
});

describe("cursorToKeep", () => {
    it("moves only with what is done while in the box", () => {
        const input = box("hello");
        input.tabIndex = 0;
        input.focus();
        window.getSelection()!.collapse(input.firstChild, 2);
        const kept = cursorToKeep(input, undefined)!;
        expect(kept.startOffset).toBe(2);

        // On an emoji button the document can still hold the box's old cursor.
        input.blur();
        window.getSelection()!.collapse(input.firstChild, 0);
        expect(cursorToKeep(input, kept)).toBe(kept);
    });
});
