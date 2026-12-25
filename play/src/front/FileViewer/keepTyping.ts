/**
 * A web page file's frame must not take what the person types elsewhere in the game: a page that was clicked may pull
 * the keyboard back for a few seconds. So while a text field has the keyboard and the mouse is not on the page, the
 * frame is inert and can take nothing. A tap with no mouse first gives the field up, and the next one reaches the page.
 * With the mouse resting on the page, a field that loses the keyboard just after being typed in gets it back.
 */
const FIELD = "input, textarea, [contenteditable]";
/** A key pressed in a field this recently: the person is typing, whatever the mouse is over. */
const TYPING_MS = 1500;

function isField(target: unknown): target is HTMLElement {
    return target instanceof HTMLElement && target.matches(FIELD);
}

/** Svelte action for the frame. Its parent is the box that hears the pointer while the frame is inert. */
export function keepTyping(frame: HTMLIFrameElement) {
    const box = frame.parentElement ?? frame;
    let over = false;
    let field: HTMLElement | undefined;
    let leftAt = 0;
    let typedAt = 0;
    let tabbedAt = 0;

    const settle = () => {
        frame.toggleAttribute("inert", !over && isField(document.activeElement));
    };
    const enter = (event: PointerEvent) => {
        if (event.pointerType === "touch") return;
        over = true;
        settle();
    };
    const leave = (event: PointerEvent) => {
        if (event.pointerType === "touch") return;
        over = false;
        settle();
    };
    const down = () => {
        if (frame.hasAttribute("inert") && isField(document.activeElement)) {
            document.activeElement.blur();
            // Given up on purpose: it is not handed back.
            field = undefined;
        }
        settle();
    };
    const onFocusIn = (event: FocusEvent) => {
        if (isField(event.target)) field = event.target;
        settle();
    };
    const onFocusOut = (event: FocusEvent) => {
        if (!isField(event.target)) return;
        field = event.target;
        leftAt = Date.now();
        setTimeout(settle, 0);
    };
    const onKeyDown = (event: KeyboardEvent) => {
        if (isField(event.target)) typedAt = Date.now();
        if (event.key === "Tab") tabbedAt = Date.now();
    };
    const onBlur = () => {
        setTimeout(() => {
            if (document.activeElement !== frame) return;
            const now = Date.now();
            // The person's own click on the page keeps it, unless they were typing just now.
            if (over && now - typedAt > TYPING_MS) return;
            if (now - leftAt < 200 && now - tabbedAt > 500) field?.focus();
        }, 0);
    };

    box.addEventListener("pointerenter", enter);
    box.addEventListener("pointerleave", leave);
    box.addEventListener("pointerdown", down);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    settle();
    return {
        destroy: () => {
            box.removeEventListener("pointerenter", enter);
            box.removeEventListener("pointerleave", leave);
            box.removeEventListener("pointerdown", down);
            document.removeEventListener("focusin", onFocusIn, true);
            document.removeEventListener("focusout", onFocusOut, true);
            document.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("blur", onBlur);
        },
    };
}
