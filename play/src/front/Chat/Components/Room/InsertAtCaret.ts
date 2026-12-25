/**
 * Puts `text` in the message box where the cursor last was, replacing what was selected, and leaves the cursor after
 * it. `caret` is the range kept from the box's last selection: the emoji panel can have the focus by now.
 * False when there is no such place, and the caller adds the text at the end instead.
 */
export function insertAtCaret(box: HTMLElement, caret: Range | undefined, text: string): boolean {
    if (!caret || !box.contains(caret.startContainer) || !box.contains(caret.endContainer)) return false;
    // A box emptied by hand keeps one <br> (see appendEmoji): text put beside it would start a second line.
    if (/^\s*(<br\s*\/?>)?\s*$/i.test(box.innerHTML)) return false;
    // The box's words were replaced by code (a draft put back), which leaves the kept range at the very start.
    const atStart = caret.collapsed && caret.startContainer === box && caret.startOffset === 0;
    if (atStart && document.activeElement !== box) return false;

    caret.deleteContents();
    const node = document.createTextNode(text);
    caret.insertNode(node);
    caret.setStart(node, node.length);
    caret.collapse(true);

    if (document.activeElement === box) {
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(caret.cloneRange());
    }
    return true;
}

/**
 * The cursor to remember after a selection change. Only what the person does while in the box moves it: elsewhere the
 * document can still hold the box's cursor from before an emoji was put in, and the next one would land before it.
 */
export function cursorToKeep(box: HTMLElement | undefined, kept: Range | undefined): Range | undefined {
    const selection = window.getSelection();
    if (!box || document.activeElement !== box || !selection?.rangeCount || !box.contains(selection.anchorNode)) {
        return kept;
    }
    return selection.getRangeAt(0).cloneRange();
}
