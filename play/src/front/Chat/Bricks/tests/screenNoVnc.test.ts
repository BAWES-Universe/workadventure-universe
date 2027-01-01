import { describe, expect, it } from "vitest";

/**
 * The phone's touch and keyboard send through two of the screen viewer's methods, one of them (`_sendMouse`) not in its public
 * interface (see novnc.ts). This loads the installed viewer, so an update that removes or changes it fails here and not on a phone.
 */
// @ts-expect-error the viewer ships no types; what the game uses of it is declared in novnc.ts
import Rfb from "@novnc/novnc";

describe("the installed screen viewer", () => {
    const viewer = (Rfb as unknown as { prototype: Record<string, (...args: unknown[]) => unknown> }).prototype;

    it("still has the mouse and key methods the phone uses, taking what the phone gives them", () => {
        expect(viewer._sendMouse).toBeTypeOf("function");
        expect(viewer._sendMouse).toHaveLength(3);
        expect(viewer.sendKey).toBeTypeOf("function");
        expect(viewer.focus).toBeTypeOf("function");
    });

    it("still refuses both while it only watches", () => {
        for (const method of [viewer._sendMouse, viewer.sendKey]) expect(String(method)).toContain("_viewOnly");
    });
});
