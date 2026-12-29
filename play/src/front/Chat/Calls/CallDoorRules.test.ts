import { describe, expect, it } from "vitest";
import { acceptedDirectChat, isCurrentChat, callTarget, showAllow, withCallTile } from "./CallDoorRules";
import { allowedWhen, doorWords } from "./CallDoorWords";

const stranger = { allowed: false, allowedByMe: false, isFriend: false };
const grant = { ...stranger, allowed: true, targetUuid: "copper" };
const friend = { ...grant, isFriend: true };
const me = { id: "amber", membership: "join" };
const peer = { id: "copper", membership: "join" };

describe("private call entry points", () => {
    it("shows the live line only in the current private conversation", () => {
        const live = { phase: "active", peerUuid: "copper", chatId: "lagoon" };
        expect(isCurrentChat(live, "copper", "lagoon")).toBe(true);
        expect(isCurrentChat(live, undefined, "lagoon")).toBe(true);
        expect(isCurrentChat(live, "other", "lagoon")).toBe(false);
        expect(isCurrentChat({ ...live, phase: "ringing" }, "copper", "lagoon")).toBe(false);
        expect(isCurrentChat(undefined, "copper", "lagoon")).toBe(false);
    });

    it("offers a friend or an explicit grant, never a stranger, an old server or a blocked person", () => {
        expect(callTarget(friend, false)).toBe(peer.id);
        expect(callTarget(grant, false)).toBe(peer.id);
        expect(callTarget(stranger, false)).toBeUndefined();
        expect(callTarget({ ...grant, allowed: false }, false)).toBeUndefined();
        expect(callTarget(undefined, false)).toBeUndefined();
        expect(callTarget(friend, true)).toBeUndefined();
        expect(callTarget({ ...friend, targetUuid: "" }, false)).toBeUndefined();
    });

    it("a grant in one direction does not let the person who made it call back", () => {
        const given = { ...stranger, allowedByMe: true };
        expect(callTarget(given, false)).toBeUndefined();
        expect(showAllow(given, "friends", true, false, false)).toBe(false);
        expect(showAllow(grant, "friends", true, false, false)).toBe(true);
    });

    it("requires both people to join the incoming direct chat before offering a separate tap", () => {
        const invited = { ...me, membership: "invite" };
        expect(acceptedDirectChat(true, me.id, peer.id, peer.id, [invited, peer])).toBe(false);
        expect(acceptedDirectChat(true, me.id, peer.id, peer.id, [me, peer])).toBe(true);
        expect(acceptedDirectChat(true, me.id, peer.id, me.id, [me, peer])).toBe(false);
        expect(acceptedDirectChat(false, me.id, peer.id, peer.id, [me, peer])).toBe(false);
        expect(acceptedDirectChat(true, me.id, peer.id, peer.id, [me, peer, { ...peer, id: "blue" }])).toBe(false);
        expect(acceptedDirectChat(true, me.id, peer.id, peer.id, [me, { ...peer, membership: "leave" }])).toBe(false);
    });

    it("never grants automatically and respects Nobody, both blocks and unavailable settings", () => {
        expect(showAllow(stranger, "friends", true, false, false)).toBe(true);
        expect(showAllow(stranger, "friends", false, false, false)).toBe(false);
        expect(showAllow(stranger, "nobody", true, false, false)).toBe(false);
        expect(showAllow(stranger, "friends", true, true, false)).toBe(false);
        expect(showAllow(stranger, "friends", true, false, true)).toBe(false);
        expect(showAllow(undefined, "friends", true, false, false)).toBe(false);
        expect(showAllow(stranger, undefined, true, false, false)).toBe(false);
    });

    it("keeps Invite separate and preserves the stranger's grid", () => {
        const actions = ["walk", "invite", "message", "profile"].map((key) => ({ testId: `wokamenu-${key}-button` }));
        const call = { testId: "call" };
        expect(withCallTile(actions, undefined)).toBe(actions);
        expect(withCallTile(actions, call)).toEqual([actions[0], actions[1], call, actions[2], actions[3]]);
        expect(actions).toHaveLength(4);
    });

    it("labels Arabic controls and falls back to English for every other locale", () => {
        for (const value of Object.values(doorWords("ar"))) {
            expect(typeof value === "string" ? value : value("")).toMatch(/[\u0600-\u06ff]/);
        }
        expect(doorWords("fr").who).toBe("Who can call you");
        expect(doorWords("ar").allow).toBe("السماح بالاتصال");
        // The code the game actually uses for Arabic.
        expect(doorWords("ar-SA").allow).toBe("السماح بالاتصال");
        const now = new Date(2026, 11, 29, 12).getTime();
        const day = allowedWhen(now, now, "fr");
        expect(doorWords("fr").granted(day)).toBe("You allowed calls today");
        expect(allowedWhen(now, now, "ar")).toBe("اليوم");
    });
});
