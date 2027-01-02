import { describe, expect, it } from "vitest";

import { artifactCredit, brickCalled, personNameToShow, type ArtifactCreditWords } from "./artifactCredit";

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

describe("the credit says the Brick is a Brick", () => {
    it('puts "Brick" after the Brick\'s name, with or without a person', () => {
        expect(artifactCredit({ maker: "Midas", owner: "Khalid" }, words)).toBe("By Khalid with Midas Brick");
        expect(artifactCredit({ maker: "Midas", owner: "Khalid", yours: true }, words)).toBe("By you with Midas Brick");
        expect(artifactCredit({ maker: "Midas" }, words)).toBe("By Midas Brick");
    });

    it("never says it twice for a name that already does", () => {
        for (const name of [
            "Brick",
            "Big Boss Brick",
            "BigBossBrick",
            "Brick Master",
            "Lego Bricks",
            "بريك",
            "بريك ميداس",
            "Midas Brick",
            "MyBrick 2",
        ]) {
            expect(brickCalled(name)).toBe(name);
        }
    });

    it('adds it where "brick" is only part of another word, and nothing to an empty name', () => {
        expect(brickCalled("Brickell")).toBe("Brickell Brick");
        expect(brickCalled("Kubrick")).toBe("Kubrick Brick");
        expect(brickCalled("Goldbrick")).toBe("Goldbrick Brick");
        expect(brickCalled("  ")).toBe("");
    });
});
