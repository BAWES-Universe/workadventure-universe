import { describe, expect, it } from "vitest";

import { artifactCredit, linkPageCredit, personNameToShow, type ArtifactCreditWords } from "./artifactCredit";

const words: ArtifactCreditWords = {
    by: ({ maker }) => `By ${maker}`,
    byPersonWith: ({ person, maker }) => `By ${person} with ${maker}`,
    byYouWith: ({ maker }) => `By you with ${maker}`,
};

describe("who a page is by", () => {
    it("names the person who asked with the Brick", () => {
        expect(artifactCredit({ maker: "Brick", owner: "AH(Melon)" }, words)).toBe("By AH(Melon) with Brick");
    });

    it("says 'you' to the person themselves", () => {
        expect(artifactCredit({ maker: "Brick", owner: "AH(Melon)", yours: true }, words)).toBe("By you with Brick");
    });

    it("names the Brick alone when there is no person: a guest's page, or a server that does not say", () => {
        expect(artifactCredit({ maker: "Brick", owner: null }, words)).toBe("By Brick");
        expect(artifactCredit({ maker: "Brick", owner: "  " }, words)).toBe("By Brick");
        expect(artifactCredit({ maker: "Brick" }, words)).toBe("By Brick");
    });

    it("never puts an email address where a name goes", () => {
        expect(artifactCredit({ maker: "Brick", owner: "melon@example.com" }, words)).toBe("By Brick");
        expect(personNameToShow("AH(Melon)")).toBe("AH(Melon)");
        expect(personNameToShow("melon@example.com")).toBeUndefined();
        expect(personNameToShow(null)).toBeUndefined();
    });
});

describe("what the page a link opens reads", () => {
    it("is quoted in English, as that page is", () => {
        expect(linkPageCredit("AH(Melon)", "Brick")).toBe("By AH(Melon) with Brick");
    });
});
