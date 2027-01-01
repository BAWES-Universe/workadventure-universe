/**
 * What the person's fingers and phone keyboard send to a Brick's computer (mock slice 3). All of it goes through one object that the screen
 * connection hands out only while the person has the keyboard (see ScreenSession.input): while they only watch there is nothing to call,
 * so nothing can leave the phone. The viewer itself drops input too while it is view only; this is the second lock.
 */
import type { Point } from "./BrickScreenTouch";
import type { RfbConnection } from "./novnc";

export type MouseButton = "left" | "right";

export interface ScreenInput {
    /** A key of the computer's keyboard. Without `down` it is pressed and let go. */
    key(keysym: number, code: string | null, down?: boolean): void;
    /** The mouse on the computer, where the finger is on the phone (page coordinates). */
    mouse(type: "move" | "down" | "up", at: Point, button?: MouseButton): void;
    /** The wheel of the mouse: `dy` is how far the page should move down (positive) or up (negative), in pixels. */
    wheel(at: Point, dx: number, dy: number): void;
}

export const KEYSYM = {
    Backspace: 0xff08,
    Tab: 0xff09,
    Enter: 0xff0d,
    Escape: 0xff1b,
    ArrowLeft: 0xff51,
    ArrowUp: 0xff52,
    ArrowRight: 0xff53,
    ArrowDown: 0xff54,
    Delete: 0xffff,
    Home: 0xff50,
    End: 0xff57,
    PageUp: 0xff55,
    PageDown: 0xff56,
} as const;

/** The key code the viewer uses for a named key (its scancode table), so the computer gets a real key press. */
export const KEY_CODE = {
    Backspace: "Backspace",
    Tab: "Tab",
    Enter: "Enter",
    Escape: "Escape",
    ArrowLeft: "ArrowLeft",
    ArrowUp: "ArrowUp",
    ArrowRight: "ArrowRight",
    ArrowDown: "ArrowDown",
    Delete: "Delete",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
} as const;

export type NamedKey = keyof typeof KEYSYM;

/** The key symbol of one typed character: Latin-1 as it is, everything else as a Unicode symbol. */
export function keysymForChar(char: string): number {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0) return 0;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0;
    if (code < 0x100) return code;
    return 0x01000000 + code;
}

/** What changed between the text the hidden box held and what it holds now, as keys: how many to take back, and what to type after. */
export function typedChange(before: string, after: string): { back: number; text: string } {
    const a = Array.from(before);
    const b = Array.from(after);
    let same = 0;
    while (same < a.length && same < b.length && a[same] === b[same]) same += 1;
    return { back: a.length - same, text: b.slice(same).join("") };
}

/** Types text on the computer, one key a character. A line break is Enter. */
export function typeText(input: ScreenInput, text: string): void {
    for (const char of text) {
        if (char === "\n" || char === "\r") {
            input.key(KEYSYM.Enter, KEY_CODE.Enter);
            continue;
        }
        if (char === "\t") {
            input.key(KEYSYM.Tab, KEY_CODE.Tab);
            continue;
        }
        const keysym = keysymForChar(char);
        if (keysym) input.key(keysym, null);
    }
}

export function pressNamedKey(input: ScreenInput, key: NamedKey, times = 1): void {
    for (let i = 0; i < times; i += 1) input.key(KEYSYM[key], KEY_CODE[key]);
}

/**
 * The viewer grabs the mouse when a button goes down, with a see-through cover over the whole page that is taken away again by the mouse
 * button coming up *on that cover* (as a real mouse does). The mouse events made here go straight to the picture, never through the cover,
 * so the cover would stay and catch every later touch. Letting the button go on the cover as well makes the viewer take it away.
 */
const VIEWER_COVER = "noVNC_mouse_capture_elem";
function releaseViewerCapture(at: Point, button: number) {
    const cover = document.getElementById(VIEWER_COVER);
    if (cover) {
        cover.dispatchEvent(
            new MouseEvent("mouseup", {
                bubbles: true,
                cancelable: true,
                clientX: at.x,
                clientY: at.y,
                buttons: 0,
                button,
            })
        );
    }
}

/**
 * The input for one open connection. The mouse goes as the browser's own mouse events on the viewer's picture, which the viewer turns into
 * what the computer needs (where on the screen, which button, how fast); keys go through the viewer's own key call.
 */
export function createScreenInput(connection: RfbConnection, target: HTMLElement): ScreenInput {
    const canvas = () => target.querySelector("canvas");
    const mouseEvent = (type: string, at: Point, buttons: number, button: number) =>
        new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: at.x,
            clientY: at.y,
            buttons,
            button,
        });
    return {
        key(keysym, code, down) {
            if (connection.viewOnly) return;
            connection.sendKey(keysym, code, down);
        },
        mouse(type, at, button = "left") {
            if (connection.viewOnly) return;
            const picture = canvas();
            if (!picture) return;
            const code = button === "left" ? 0 : 2;
            const mask = button === "left" ? 1 : 2;
            if (type === "move") picture.dispatchEvent(mouseEvent("mousemove", at, 0, 0));
            else if (type === "down") {
                picture.dispatchEvent(mouseEvent("mousemove", at, 0, 0));
                picture.dispatchEvent(mouseEvent("mousedown", at, mask, code));
            } else {
                picture.dispatchEvent(mouseEvent("mouseup", at, 0, code));
                releaseViewerCapture(at, code);
            }
        },
        wheel(at, dx, dy) {
            if (connection.viewOnly) return;
            const picture = canvas();
            if (!picture) return;
            picture.dispatchEvent(
                new WheelEvent("wheel", {
                    bubbles: true,
                    cancelable: true,
                    clientX: at.x,
                    clientY: at.y,
                    deltaX: dx,
                    deltaY: dy,
                    deltaMode: 0,
                })
            );
        },
    };
}
