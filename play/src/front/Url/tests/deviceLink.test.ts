// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { captureDeviceLink, forgetDeviceLink, pendingDeviceLink, takeDeviceLinkSignIn } from "../deviceLink";

const SECRET = "q3Jr8vK1nB7yTzWm4cHs9dLp2aXe6fGu0oIiYyRrTt_";

describe("the address in a device's square", () => {
    beforeEach(() => {
        localStorage.clear();
        window.history.replaceState(null, "", "/");
    });

    it("takes the secret out of the address and keeps it, leaving the rest of the hash", () => {
        window.history.replaceState(null, "", `/_/global/maps.example.com/map.tmj?a=1#start&device=${SECRET}`);
        captureDeviceLink();
        expect(window.location.hash).toBe("#start");
        expect(window.location.search).toBe("?a=1");
        expect(pendingDeviceLink()).toBe(SECRET);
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
        expect(pendingDeviceLink()).toBe(SECRET);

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
});
