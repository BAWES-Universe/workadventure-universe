import { describe, expect, it, vi } from "vitest";
import type { Relationship } from "../../../Stores/FriendsStore";
import { invitationReaches } from "../InvitationReach";

const { signedIn } = vi.hoisted(() => ({ signedIn: { now: true } }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: { isLogged: () => signedIn.now } }));

const friends = new Map<string, Relationship>([["amal", "friends"]]);

describe("invitationReaches", () => {
    it("reaches friends and people of one universe, and no stranger with an account", () => {
        signedIn.now = true;
        expect(invitationReaches({ uuid: "amal", isGuest: false }, friends)).toBe(true);
        expect(invitationReaches({ uuid: "dana", isGuest: false, sharesUniverse: true }, friends)).toBe(true);
        expect(invitationReaches({ uuid: "visitor", isGuest: false }, friends)).toBe(false);
    });

    it("lets a guest be asked by anyone around, and a guest ask only guests", () => {
        signedIn.now = false;
        expect(invitationReaches({ uuid: "guest", isGuest: true }, friends)).toBe(true);
        expect(invitationReaches({ uuid: "dana", isGuest: false, sharesUniverse: true }, friends)).toBe(false);
    });
});
