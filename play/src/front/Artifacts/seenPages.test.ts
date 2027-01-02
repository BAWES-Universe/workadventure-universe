import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimSeenPages, forgetSeenPages, rememberSeenPage, seenProofOf } from "./seenPages";

// The tests share one page: this stands for the next page load after one of them signed out
beforeEach(() => claimSeenPages("uuid-next", false));

describe("pages this browser was shown by their link", () => {
    afterEach(() => localStorage.clear());

    it("keeps each page's proof, and nothing for a page it was not shown", () => {
        rememberSeenPage("a", "proof-a");
        rememberSeenPage("b", "proof-b");
        rememberSeenPage("c", undefined);
        expect(seenProofOf("a")).toBe("proof-a");
        expect(seenProofOf("b")).toBe("proof-b");
        expect(seenProofOf("c")).toBeUndefined();
    });

    it("forgets only the oldest once it is full", () => {
        for (let i = 0; i <= 200; i++) rememberSeenPage(`page-${i}`, `proof-${i}`);
        expect(seenProofOf("page-0")).toBeUndefined();
        expect(seenProofOf("page-1")).toBe("proof-1");
        expect(seenProofOf("page-200")).toBe("proof-200");
    });

    it("answers nothing when what is kept cannot be read", () => {
        localStorage.setItem("universe.seenPages", "not json");
        expect(seenProofOf("a")).toBeUndefined();
        rememberSeenPage("a", "proof-a");
        expect(seenProofOf("a")).toBe("proof-a");
    });

    it("forgets every page on sign-out", () => {
        rememberSeenPage("a", "proof-a");
        forgetSeenPages();
        expect(seenProofOf("a")).toBeUndefined();
    });
});

describe("who the kept pages belong to", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        // A completed sign-out resets the store
        forgetSeenPages();
        localStorage.clear();
    });

    const failing = (method: "getItem" | "setItem" | "removeItem", keys: string[]) => {
        const real = Storage.prototype[method] as (this: Storage, key: string, value?: string) => string | null;
        vi.spyOn(Storage.prototype, method).mockImplementation(function (this: Storage, key: string, value?: string) {
            if (this === window.localStorage && keys.includes(key)) throw new Error("storage unavailable");
            return real.call(this, key, value) as never;
        });
    };

    it.each([
        ["a guest who signs in", undefined, ["uuid-a", true], "proof"],
        ["the same account", "uuid-a", ["uuid-a", true], "proof"],
        ["another account", "uuid-a", ["uuid-b", true], undefined],
        ["a guest after an account", "uuid-a", ["uuid-guest", false], undefined],
        ["another guest", undefined, ["uuid-guest", false], "proof"],
    ] as const)("keeps or forgets them for %s", (_case, before, [uuid, signedIn], kept) => {
        if (before) claimSeenPages(before, true);
        rememberSeenPage("a", "proof");
        claimSeenPages(uuid, signedIn);
        expect(seenProofOf("a")).toBe(kept);
    });

    it("a change of person, list not removable", () => {
        claimSeenPages("uuid-a", true);
        rememberSeenPage("a", "proof");
        failing("removeItem", ["universe.seenPages"]);
        failing("setItem", ["universe.seenPages"]);
        claimSeenPages("uuid-b", true);
        expect(seenProofOf("a")).toBeUndefined();
        vi.restoreAllMocks();
        claimSeenPages("uuid-b", true);
        expect(seenProofOf("a")).toBeUndefined();
    });

    it("a sign-out, list not removable", () => {
        rememberSeenPage("a", "proof");
        failing("removeItem", ["universe.seenPages"]);
        failing("setItem", ["universe.seenPages"]);
        forgetSeenPages();
        expect(seenProofOf("a")).toBeUndefined();
        vi.restoreAllMocks();
        claimSeenPages("uuid-guest", false);
        expect(seenProofOf("a")).toBeUndefined();
    });

    it("a sign-in, owner not writable", () => {
        rememberSeenPage("a", "proof");
        failing("setItem", ["universe.seenPagesOwner"]);
        claimSeenPages("uuid-a", true);
        expect(seenProofOf("a")).toBeUndefined();
        rememberSeenPage("b", "proof");
        vi.restoreAllMocks();
        expect(seenProofOf("b")).toBeUndefined();
        claimSeenPages("uuid-b", true);
        expect(seenProofOf("a")).toBeUndefined();
        expect(seenProofOf("b")).toBeUndefined();
    });

    it("the same account, nothing writable", () => {
        claimSeenPages("uuid-a", true);
        rememberSeenPage("a", "proof");
        failing("setItem", ["universe.seenPages", "universe.seenPagesOwner"]);
        claimSeenPages("uuid-a", true);
        expect(seenProofOf("a")).toBe("proof");
    });

    it("a sign-in, owner not readable", () => {
        claimSeenPages("uuid-a", true);
        rememberSeenPage("a", "proof");
        failing("getItem", ["universe.seenPagesOwner"]);
        claimSeenPages("uuid-a", true);
        expect(seenProofOf("a")).toBeUndefined();
    });
});

describe("pages open since before a change of person", () => {
    afterEach(() => localStorage.clear());

    it.each([
        ["loaded before another tab changed the list", 1000, undefined],
        ["loaded after it", -1000, "proof"],
    ] as const)("a page %s", (_case, offset, kept) => {
        localStorage.setItem("universe.seenPagesChangedAt", String(performance.timeOrigin + offset));
        rememberSeenPage("a", "proof");
        expect(seenProofOf("a")).toBe(kept);
    });
});

describe("an answer that lands after sign-out", () => {
    afterEach(() => localStorage.clear());

    it("adds nothing until someone is playing again", () => {
        forgetSeenPages();
        rememberSeenPage("a", "proof");
        expect(seenProofOf("a")).toBeUndefined();
        claimSeenPages("uuid-guest", false);
        rememberSeenPage("a", "proof");
        expect(seenProofOf("a")).toBe("proof");
    });
});
