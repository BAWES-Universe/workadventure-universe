import { describe, expect, it } from "vitest";
import { MetaTagsDefaultValue } from "../MetaTagsBuilder";

/**
 * Issue #3 (part of epic #1): the PWA manifest must ship BAWES Universe branding so the app installs
 * correctly on mobile browsers and Capacitor picks up the right identity. The manifest icons are the
 * default set the pusher hands to buildWebManifest, so they must be the branded 192px + maskable 512px.
 */
describe("MetaTagsDefaultValue manifest icons (Universe PWA branding)", () => {
    const icons = MetaTagsDefaultValue.manifestIcons;

    it("ships a 192px 'any' icon and a 512px 'any maskable' icon", () => {
        expect(icons).toEqual([
            { src: "/static/universe-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "/static/universe-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ]);
    });

    it("points at the branded Universe icons, never the old generic favicons", () => {
        for (const icon of icons) {
            expect(icon.src).toContain("universe-icon");
            expect(icon.src).not.toContain("favicons");
        }
    });

    it("keeps the app identity Universe", () => {
        expect(MetaTagsDefaultValue.appName).toBe("Universe");
        expect(MetaTagsDefaultValue.shortAppName).toBe("Universe");
    });
});