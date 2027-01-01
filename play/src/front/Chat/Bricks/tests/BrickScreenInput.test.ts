import { describe, expect, it, vi } from "vitest";
import {
    KEYSYM,
    createScreenInput,
    keysymForChar,
    pressNamedKey,
    typeText,
    typedChange,
    type ScreenInput,
} from "../Computer/BrickScreenInput";
import type { RfbConnection } from "../Computer/novnc";

describe("typing on the computer from the phone keyboard", () => {
    it("works out the keys for what changed in the hidden box", () => {
        expect(typedChange("", "a")).toEqual({ back: 0, text: "a" });
        expect(typedChange("ab", "abc")).toEqual({ back: 0, text: "c" });
        expect(typedChange("abc", "ab")).toEqual({ back: 1, text: "" });
        // A phone fixing a word it just typed: take it back and type it again
        expect(typedChange("teh", "the")).toEqual({ back: 2, text: "he" });
        expect(typedChange("héllo", "hello")).toEqual({ back: 4, text: "ello" });
        expect(typedChange("same", "same")).toEqual({ back: 0, text: "" });
    });

    it("counts characters, not code units (an emoji is one key back)", () => {
        expect(typedChange("a😀", "a")).toEqual({ back: 1, text: "" });
    });

    it("gives Latin letters their own key and anything else a Unicode key", () => {
        expect(keysymForChar("a")).toBe(0x61);
        expect(keysymForChar("é")).toBe(0xe9);
        expect(keysymForChar("ع")).toBe(0x01000000 + 0x0639);
        expect(keysymForChar("\u0007")).toBe(0);
    });

    it("types a line break as Enter and each letter as a key", () => {
        const sent: Array<[number, string | null]> = [];
        const input: ScreenInput = {
            key: (keysym, code) => sent.push([keysym, code]),
            mouse: vi.fn(),
            wheel: vi.fn(),
        };
        typeText(input, "hi\n");
        expect(sent).toEqual([
            [0x68, null],
            [0x69, null],
            [KEYSYM.Enter, "Enter"],
        ]);
        sent.length = 0;
        pressNamedKey(input, "Backspace", 2);
        expect(sent).toEqual([
            [KEYSYM.Backspace, "Backspace"],
            [KEYSYM.Backspace, "Backspace"],
        ]);
    });
});

describe("the input on an open connection", () => {
    function open(viewOnly: boolean) {
        const target = document.createElement("div");
        const canvas = document.createElement("canvas");
        target.appendChild(canvas);
        const events: string[] = [];
        for (const type of ["mousemove", "mousedown", "mouseup", "wheel"]) {
            canvas.addEventListener(type, (event) => {
                const mouse = event as MouseEvent;
                events.push(
                    `${type} ${mouse.clientX},${mouse.clientY} b${mouse.buttons}${
                        type === "wheel" ? ` d${(event as WheelEvent).deltaY}` : ""
                    }`
                );
            });
        }
        const sendKey = vi.fn();
        const connection = { viewOnly, sendKey } as unknown as RfbConnection;
        return { input: createScreenInput(connection, target), events, sendKey, connection };
    }

    it("moves, presses and lets go of the mouse where the finger is, with the right button", () => {
        const { input, events } = open(false);
        input.mouse("down", { x: 5, y: 6 }, "left");
        input.mouse("up", { x: 5, y: 6 }, "left");
        input.mouse("down", { x: 7, y: 8 }, "right");
        input.mouse("up", { x: 7, y: 8 }, "right");
        expect(events).toEqual([
            "mousemove 5,6 b0",
            "mousedown 5,6 b1",
            "mouseup 5,6 b0",
            "mousemove 7,8 b0",
            "mousedown 7,8 b2",
            "mouseup 7,8 b0",
        ]);
    });

    it("lets the button go on the viewer's page cover too, or the cover would stay over the page and catch every later touch", () => {
        const cover = document.createElement("div");
        cover.id = "noVNC_mouse_capture_elem";
        document.body.appendChild(cover);
        const released = vi.fn();
        cover.addEventListener("mouseup", released);
        const { input } = open(false);
        input.mouse("down", { x: 5, y: 6 }, "left");
        expect(released).not.toHaveBeenCalled();
        input.mouse("up", { x: 5, y: 6 }, "left");
        expect(released).toHaveBeenCalledTimes(1);
        cover.removeEventListener("mouseup", released);
        cover.remove();
    });

    it("scrolls with the wheel", () => {
        const { input, events } = open(false);
        input.wheel({ x: 1, y: 2 }, 0, 120);
        expect(events).toEqual(["wheel 1,2 b0 d120"]);
    });

    it("sends nothing when the viewer is view only (a second lock behind the screen's own)", () => {
        const { input, events, sendKey } = open(true);
        input.mouse("down", { x: 5, y: 6 });
        input.mouse("move", { x: 5, y: 6 });
        input.wheel({ x: 1, y: 2 }, 0, 120);
        input.key(0x61, null);
        expect(events).toEqual([]);
        expect(sendKey).not.toHaveBeenCalled();
    });

    it("sends nothing the moment the connection turns view only again", () => {
        const { input, events, sendKey, connection } = open(false);
        connection.viewOnly = true;
        input.mouse("down", { x: 5, y: 6 });
        input.key(0x61, null);
        expect(events).toEqual([]);
        expect(sendKey).not.toHaveBeenCalled();
    });
});
