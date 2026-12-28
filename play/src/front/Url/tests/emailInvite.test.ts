// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { captureEmailInvite, forgetEmailInvite, pendingEmailInvite, takeEmailInviteSignIn } from "../emailInvite";

const TOKEN = "q3Jr8vK1nB7yTzWm4cHs9dLp2aXe6fGu0oIiYyRrTt_";

describe("the link in an invitation email", () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        window.history.replaceState(null, "", "/");
    });

    it("takes the token out of the address and keeps it, leaving the rest of the hash", () => {
        window.history.replaceState(null, "", `/_/global/maps.example.com/map.tmj?a=1#start&emailInvite=${TOKEN}`);
        captureEmailInvite();
        expect(window.location.hash).toBe("#start");
        expect(window.location.search).toBe("?a=1");
        expect(pendingEmailInvite()).toBe(TOKEN);
    });

    it("leaves an address without one alone, and keeps nothing from a broken one", () => {
        window.history.replaceState(null, "", "/#start");
        captureEmailInvite();
        expect(window.location.hash).toBe("#start");
        expect(pendingEmailInvite()).toBeNull();

        window.history.replaceState(null, "", "/#emailInvite=<script>");
        captureEmailInvite();
        expect(window.location.hash).toBe("");
        expect(pendingEmailInvite()).toBeNull();
    });

    it("sends to sign in once for each press of the link", () => {
        window.history.replaceState(null, "", `/#emailInvite=${TOKEN}`);
        captureEmailInvite();
        expect(takeEmailInviteSignIn()).toBe(true);
        expect(takeEmailInviteSignIn()).toBe(false);
        expect(pendingEmailInvite()).toBe(TOKEN);

        window.history.replaceState(null, "", `/#emailInvite=${TOKEN}`);
        captureEmailInvite();
        expect(takeEmailInviteSignIn()).toBe(true);
    });

    it("forgets it once opened, or after a day", () => {
        window.history.replaceState(null, "", `/#emailInvite=${TOKEN}`);
        captureEmailInvite();
        forgetEmailInvite(TOKEN);
        expect(pendingEmailInvite()).toBeNull();

        window.history.replaceState(null, "", `/#emailInvite=${TOKEN}`);
        captureEmailInvite(Date.now() - 25 * 60 * 60 * 1000);
        expect(pendingEmailInvite()).toBeNull();
    });

    describe("in two tabs", () => {
        const OTHER = "Zk4Pq9wX2cV7bN1mA5sD8fG3hJ6kL0_-tRyUiOpEeWw";
        /** Another tab: the device's storage is shared, a tab's own is not. */
        function inAnotherTab(act: () => void) {
            const own = Object.entries({ ...sessionStorage });
            sessionStorage.clear();
            act();
            sessionStorage.clear();
            for (const [key, value] of own) sessionStorage.setItem(key, value);
        }
        const press = (token: string) => {
            window.history.replaceState(null, "", `/#emailInvite=${token}`);
            captureEmailInvite();
        };

        it("opens each invitation in its own tab, and one that was opened does not take the newer one away", () => {
            press(TOKEN);
            inAnotherTab(() => press(OTHER));
            expect(pendingEmailInvite()).toBe(TOKEN);
            expect(takeEmailInviteSignIn()).toBe(true);
            forgetEmailInvite(TOKEN);
            // Still there for the tab it waits in, and for one that signing up ends in; not asked to sign in yet
            expect(pendingEmailInvite()).toBe(OTHER);
            expect(takeEmailInviteSignIn()).toBe(true);
        });

        it("goes on in a new tab when signing up ends there", () => {
            press(TOKEN);
            inAnotherTab(() => {
                expect(pendingEmailInvite()).toBe(TOKEN);
                expect(takeEmailInviteSignIn()).toBe(true);
                forgetEmailInvite(TOKEN);
                expect(pendingEmailInvite()).toBeNull();
            });
            // The tab it was pressed in does not open it once more, unless the link is pressed again
            expect(pendingEmailInvite()).toBeNull();
            press(TOKEN);
            expect(pendingEmailInvite()).toBe(TOKEN);
        });

        it("keeps the one a tab went on with, when a link is pressed in another tab while it signs in", () => {
            inAnotherTab(() => press(TOKEN));
            expect(pendingEmailInvite()).toBe(TOKEN);
            inAnotherTab(() => press(OTHER));
            expect(pendingEmailInvite()).toBe(TOKEN);
        });
    });
});
