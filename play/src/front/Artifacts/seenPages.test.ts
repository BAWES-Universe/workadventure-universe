import { afterEach, describe, expect, it } from "vitest";
import { forgetSeenPages, rememberSeenPage, seenProofOf } from "./seenPages";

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
