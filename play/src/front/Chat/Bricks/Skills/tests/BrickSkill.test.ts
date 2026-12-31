import { describe, expect, it } from "vitest";
import { problemOf, readSkillDetail, readSkillOffer, readSkills, skillLook } from "../BrickSkill";

const card = {
    id: "s1",
    title: "Fill in PDF forms",
    description: "Fills in PDF forms.",
    source: "link",
    origin: "github.com/anthropics/skills",
    on: true,
    addedAt: "2026-12-25T10:00:00.000Z",
    programs: 2,
    files: 6,
};

describe("what Orbit answers about a Brick's skills", () => {
    it("reads each whole skill and what comes from Universe, and nothing else", () => {
        const read = readSkills({
            skills: [card, { id: "s2" }, { ...card, id: "s3", source: "somewhere" }],
            universe: [{ name: "look-things-up", title: { en: "Look things up", ar: "" }, about: {}, added: true }, {}],
        });
        expect(read?.skills).toEqual([card]);
        expect(read?.universe).toEqual([
            { name: "look-things-up", title: { en: "Look things up", ar: "" }, about: { en: "", ar: "" }, added: true },
        ]);
        expect(readSkills({ lessons: [] })).toBeUndefined();
    });

    it("reads one skill with its files and why a check waits", () => {
        const detail = readSkillDetail({
            ...card,
            status: "checking",
            reason: null,
            waiting: "usage",
            files: [{ path: "SKILL.md", text: "# PDF" }, { path: "x" }],
        });
        expect(detail).toMatchObject({
            status: "checking",
            waiting: "usage",
            files: [{ path: "SKILL.md", text: "# PDF" }],
        });
        expect(readSkillDetail({ ...card, files: [] })).toBeUndefined();
    });

    it("names a refusal only when Orbit named it", () => {
        expect(problemOf({ code: "goes_online" })).toBe("goes_online");
        expect(problemOf({ code: "other" })).toBeUndefined();
        expect(problemOf(new Error("offline"))).toBeUndefined();
    });
});

describe("the offer to keep a skill", () => {
    const content = {
        msgtype: "m.text",
        "universe.brick_skill_offer": {
            botId: "0b7c1d2e-1111-4222-8333-944455556666",
            title: "Check supplier invoices",
            steps: "Add up the lines.",
        },
    };

    it("is read from the Brick's own message about itself only", () => {
        expect(readSkillOffer("@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test", content)).toEqual({
            botId: "0b7c1d2e-1111-4222-8333-944455556666",
            title: "Check supplier invoices",
            steps: "Add up the lines.",
        });
        expect(readSkillOffer("@bot_11111111-1111-4222-8333-944455556666:matrix.test", content)).toBeUndefined();
        expect(readSkillOffer("@omar:matrix.test", content)).toBeUndefined();
    });
});

describe("the small picture of a skill", () => {
    it("comes from its own words", () => {
        expect(
            [
                "Check supplier invoices",
                "Fill in PDF forms",
                "Make a slide deck",
                "Write our posts",
                "Water plants",
            ].map(skillLook)
        ).toEqual(["receipt", "pdf", "slides", "posts", "other"]);
    });
});
