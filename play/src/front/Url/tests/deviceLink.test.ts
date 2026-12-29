// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    captureDeviceLink,
    deviceOfTap,
    forgetDeviceLink,
    pendingDeviceLink,
    takeDeviceLinkSignIn,
} from "../deviceLink";

const SECRET = "q3Jr8vK1nB7yTzWm4cHs9dLp2aXe6fGu0oIiYyRrTt_";
const SQUARE = { path: "/admin/devices/link", fragment: `device=${SECRET}` };

describe("the address in a device's square", () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        window.history.replaceState(null, "", "/");
    });

    it("takes the secret out of the address and keeps it, leaving the rest of the hash", () => {
        window.history.replaceState(null, "", `/_/global/maps.example.com/map.tmj?a=1#start&device=${SECRET}`);
        captureDeviceLink();
        expect(window.location.hash).toBe("#start");
        expect(window.location.search).toBe("?a=1");
        expect(pendingDeviceLink()).toEqual(SQUARE);
    });

    it("leaves an address without one alone, and keeps nothing from a broken one", () => {
        window.history.replaceState(null, "", "/#start");
        captureDeviceLink();
        expect(window.location.hash).toBe("#start");
        expect(pendingDeviceLink()).toBeNull();

        window.history.replaceState(null, "", "/#device=<script>");
        captureDeviceLink();
        expect(window.location.hash).toBe("");
        expect(pendingDeviceLink()).toBeNull();
    });

    it("sends to sign in once for each scan", () => {
        window.history.replaceState(null, "", `/#device=${SECRET}`);
        captureDeviceLink();
        expect(takeDeviceLinkSignIn()).toBe(true);
        expect(takeDeviceLinkSignIn()).toBe(false);
        expect(pendingDeviceLink()).toEqual(SQUARE);

        window.history.replaceState(null, "", `/#device=${SECRET}`);
        captureDeviceLink();
        expect(takeDeviceLinkSignIn()).toBe(true);
    });

    it("forgets it once opened, or after ten minutes", () => {
        window.history.replaceState(null, "", `/#device=${SECRET}`);
        captureDeviceLink();
        forgetDeviceLink();
        expect(pendingDeviceLink()).toBeNull();

        window.history.replaceState(null, "", `/#device=${SECRET}`);
        captureDeviceLink(Date.now() - 11 * 60 * 1000);
        expect(pendingDeviceLink()).toBeNull();
    });

    it("keeps it in this tab only, so another tab has nothing and a second scan there is its own", () => {
        window.history.replaceState(null, "", `/#device=${SECRET}`);
        captureDeviceLink();
        expect(sessionStorage.getItem("deviceLink")).toContain(SECRET);
        expect(JSON.stringify(localStorage)).not.toContain(SECRET);
    });

    it("is still there when the same tab loads again, as after a sign-in that was interrupted", () => {
        window.history.replaceState(null, "", `/#device=${SECRET}`);
        captureDeviceLink();
        takeDeviceLinkSignIn();
        window.history.replaceState(null, "", "/");
        captureDeviceLink();
        expect(pendingDeviceLink()).toEqual(SQUARE);
        expect(takeDeviceLinkSignIn()).toBe(false);
    });

    it("is dropped when its time runs out while the page sits open, or at the next load", () => {
        vi.useFakeTimers();
        try {
            window.history.replaceState(null, "", `/#device=${SECRET}`);
            captureDeviceLink();
            vi.advanceTimersByTime(10 * 60 * 1000);
            expect(sessionStorage.getItem("deviceLink")).toBeNull();

            sessionStorage.setItem("deviceLink", JSON.stringify({ secret: SECRET, at: Date.now() - 11 * 60 * 1000 }));
            captureDeviceLink();
            expect(sessionStorage.getItem("deviceLink")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it("takes every device field out of the address, and keeps the one that is a secret", () => {
        const other = "b".repeat(43);
        window.history.replaceState(null, "", `/#start&device=nope&device=${SECRET}&device=${other}`);
        captureDeviceLink();
        expect(window.location.hash).toBe("#start");
        expect(pendingDeviceLink()).toEqual(SQUARE);
    });

    it("does not send to sign in when it cannot note that it did", () => {
        window.history.replaceState(null, "", `/#device=${SECRET}`);
        captureDeviceLink();
        const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("QuotaExceededError");
        });
        expect(takeDeviceLinkSignIn()).toBe(false);
        full.mockRestore();
        expect(takeDeviceLinkSignIn()).toBe(true);
    });

    it("keeps the device a tapped notification is about, to open its page", () => {
        window.history.replaceState(null, "", "/#start&my-device=4f1c2a90-77aa");
        captureDeviceLink();
        expect(window.location.hash).toBe("#start");
        expect(pendingDeviceLink()).toEqual({ path: "/admin/devices", fragment: "device-4f1c2a90-77aa" });
    });

    it("takes only a plain id from a notification, in the address or from the service worker", () => {
        window.history.replaceState(null, "", "/#my-device=../../admin");
        captureDeviceLink();
        expect(window.location.hash).toBe("");
        expect(pendingDeviceLink()).toBeNull();

        expect(deviceOfTap({ type: "openDevice", data: { device: "abc-1" } })).toBe("abc-1");
        expect(deviceOfTap({ type: "openDevice", data: { device: "a/b" } })).toBeNull();
        expect(deviceOfTap({ type: "openChat", data: { chatRoomId: "abc" } })).toBeNull();
        expect(deviceOfTap(null)).toBeNull();
    });
});
