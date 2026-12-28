// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { captureEmailInvite, forgetEmailInvite, pendingEmailInvite, takeEmailInviteSignIn } from "../emailInvite";

const TOKEN = "q3Jr8vK1nB7yTzWm4cHs9dLp2aXe6fGu0oIiYyRrTt_";

describe("the link in an invitation email", () => {
    beforeEach(() => {
        localStorage.clear();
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
        forgetEmailInvite();
        expect(pendingEmailInvite()).toBeNull();

        window.history.replaceState(null, "", `/#emailInvite=${TOKEN}`);
        captureEmailInvite(Date.now() - 25 * 60 * 60 * 1000);
        expect(pendingEmailInvite()).toBeNull();
    });
});
