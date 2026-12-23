import { beforeEach, describe, expect, it, vi } from "vitest";
import { friendCodeIn, friendLinkTarget } from "../../common/FriendLink";
import { captureFriendLink, rememberFriendLink, takeFriendLink } from "./PendingFriendLink";

describe("friend links", () => {
    const kept = new Map<string, string>();
    const location = { hash: "", pathname: "/@/bawes/hub/hall", search: "?x=1" };
    const replaceState = vi.fn();

    beforeEach(() => {
        kept.clear();
        replaceState.mockClear();
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => kept.get(key) ?? null,
            setItem: (key: string, value: string) => kept.set(key, value),
            removeItem: (key: string) => kept.delete(key),
        });
        vi.stubGlobal("window", { location, history: { state: null, replaceState } });
        vi.stubGlobal("document", { title: "Universe" });
    });

    it("sends /u/<code> into the game, and anything else to the start", () => {
        expect(friendLinkTarget("khalid-x7k3m9qa")).toBe("/#friend=khalid-x7k3m9qa");
        expect(friendLinkTarget("a&b=1")).toBe("/");
    });

    it("reads a pasted link", () => {
        expect(friendCodeIn(" bawes.net/u/khalid-x7k3m9qa ")).toBe("khalid-x7k3m9qa");
        expect(friendCodeIn("https://bawes.net/#friend=khalid-x7k3m9qa")).toBe("khalid-x7k3m9qa");
        expect(friendCodeIn("Khalid")).toBeUndefined();
    });

    it("takes the code out of the address and keeps it once, for an hour", () => {
        location.hash = "#friend=khalid-x7k3m9qa&start";
        captureFriendLink();
        expect(replaceState).toHaveBeenCalledWith(null, "Universe", "/@/bawes/hub/hall?x=1#start");
        expect(takeFriendLink()).toBe("khalid-x7k3m9qa");
        expect(takeFriendLink()).toBeUndefined();

        rememberFriendLink("khalid-x7k3m9qa", 0);
        expect(takeFriendLink(2 * 60 * 60 * 1000)).toBeUndefined();
    });

    it("leaves other addresses alone", () => {
        location.hash = "#start";
        captureFriendLink();
        expect(replaceState).not.toHaveBeenCalled();
        expect(takeFriendLink()).toBeUndefined();
    });
});
