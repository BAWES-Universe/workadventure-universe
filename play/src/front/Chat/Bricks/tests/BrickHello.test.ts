import { beforeAll, describe, expect, it } from "vitest";
import { i18nObject } from "../../../../i18n/i18n-util";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import {
    BRICK_IDEAS,
    BRICK_IDEAS_CARD,
    BRICK_START_CARD,
    BRICK_STARTERS_CARD,
    brickHello,
    brickIdeaWords,
    brickIdeasCard,
    brickStartCard,
    brickStartersCard,
} from "../BrickHello";

describe("the fixed words of a person's own Brick", () => {
    beforeAll(() => {
        loadLocale("en-US");
        loadLocale("fr-FR");
    });

    it("says hello to the person by name, in the Brick's own name", () => {
        const LL = i18nObject("en-US");
        expect(brickHello("Brick", LL, "Khalid")).toBe(
            "Hi Khalid, I'm Brick, your own helper in Universe. Ask me anything, hand me a job, or give me a goal and I'll keep at it while you're away."
        );
        expect(brickHello("Recipe Brick", LL, "  Noura ")).toContain("Hi Noura, I'm Recipe Brick,");
    });

    it("says hello without a name when the game has none", () => {
        const LL = i18nObject("en-US");
        for (const name of [undefined, null, "", "   "]) {
            expect(brickHello("Brick", LL, name)).toBe(
                "Hi, I'm Brick, your own helper in Universe. Ask me anything, hand me a job, or give me a goal and I'll keep at it while you're away."
            );
        }
    });

    it("offers the ways to start that work today, on a question card that never runs out", () => {
        const card = brickStartersCard(i18nObject("en-US"));
        expect(card.id).toBe(BRICK_STARTERS_CARD);
        expect(card.title).toBe("Where shall we start?");
        expect(card.question).toEqual({
            multiple: false,
            choices: [
                { id: "ideas", label: "See what I can do", line: "A few ideas to start with" },
                { id: "apps", label: "Connect my apps", line: "Email, calendar, GitHub and more" },
                { id: "goal", label: "Give me a goal", line: "I plan it and keep at it while you're away" },
                { id: "make", label: "Make another Brick", line: "One for a single job, like your recipes" },
            ],
        });
        expect(card.options).toEqual([]);
        expect(card.lines).toEqual([]);
        expect(card.expiresAt).toBeGreaterThan(Date.now() + 100 * 365 * 24 * 3600 * 1000);
    });

    it("gives a Brick that another Brick made one question, Start, instead of the list of ways to start", () => {
        const LL = i18nObject("en-US");
        const card = brickStartCard({ name: "Recipe Brick", description: "Keeps your mum's recipes" }, LL);
        expect(card.id).toBe(BRICK_START_CARD);
        expect(card.title).toBe("Start on “Keeps your mum's recipes”?");
        expect(card.question).toEqual({ multiple: false, choices: [{ id: "start", label: "Start", line: "" }] });
        expect(card.expiresAt).toBeGreaterThan(Date.now() + 100 * 365 * 24 * 3600 * 1000);
        expect(LL.chat.brick.startGo()).toBe("Go ahead and start.");
        expect(LL.chat.brick.readyHead({ name: "Recipe Brick" })).toBe("Recipe Brick is ready");
        expect(LL.chat.brick.tellItFirst()).toBe("Or tell it something first");
        // With no line of its own, its name stands in for the job
        expect(brickStartCard({ name: "Recipe Brick", description: null }, LL).title).toBe("Start on “Recipe Brick”?");
    });

    it("uses the maker and job for a missing hello in either language and keeps a custom hello", () => {
        loadLocale("ar-SA");
        const en = i18nObject("en-US");
        const ar = i18nObject("ar-SA");
        const made = { madeBy: { name: "Brick", id: "maker" }, isDefault: false, description: "Recipes" };
        expect(brickHello("Recipe Brick", en, "Sara", null, made)).toBe(
            "Hi Sara, I'm Recipe Brick. Brick made me to help with: Recipes. Tap Start and I'll begin."
        );
        expect(brickHello("Recipe Brick", en, null, null, made)).toContain("Hi, I'm Recipe Brick.");
        expect(brickHello("Recipe Brick", ar, "سارة", null, made)).toContain("مرحبًا سارة");
        expect(brickHello("Recipe Brick", ar, null, null, made)).toContain("اضغط «ابدأ»");
        expect(brickHello("Recipe Brick", ar, null, "  أهلاً  ", made)).toBe("أهلاً");
        expect(brickHello("Brick", en, "Sara", null, { ...made, isDefault: true })).toContain("your own helper");
        expect(brickStartCard({ name: "Brick", description: "الوصفات" }, ar).title).toBe("هل أبدأ في «الوصفات»؟");
        expect(ar.chat.brick.startGo()).toBe("تفضّل وابدأ.");
    });

    it("lists the ideas a Brick can do today, each with the words a tap sends", () => {
        const LL = i18nObject("en-US");
        const card = brickIdeasCard(LL);
        expect(card.id).toBe(BRICK_IDEAS_CARD);
        expect(card.title).toBe("What shall I take on?");
        expect(card.question?.multiple).toBe(false);
        expect(card.question?.choices.map((choice) => choice.id)).toEqual([...BRICK_IDEAS]);
        expect(card.question?.choices.map((choice) => choice.label)).toEqual([
            "Brief you every morning",
            "Keep watch on a price",
            "Work toward a goal with you",
            "Write something with you",
            "Read a web page for you",
            "Go through a file with you",
            "Think something through with you",
        ]);
        for (const choice of card.question?.choices ?? []) {
            expect(choice.line).toBeTruthy();
            expect(brickIdeaWords(choice.id, LL)).toBeTruthy();
        }
        expect(card.question?.choices.slice(0, 3).map((choice) => choice.line)).toEqual([
            "Your day and the weather, at 7:30 on workdays",
            "Tell me what, and I'll say when it drops",
            "Like a visa sorted before your trip",
        ]);
        expect(brickIdeaWords("brief", LL)).toBe("Brief me every morning.");
        expect(brickIdeaWords("watch", LL)).toBe("Keep watch on a price for me.");
        expect(brickIdeaWords("goal", LL)).toBe("Work toward a goal with me.");
        expect(brickIdeaWords("write", LL)).toBe("Help me write something.");
        expect(brickIdeaWords("web", LL)).toBe("Read a web page for me.");
        expect(brickIdeaWords("file", LL)).toBe("Go through a file with me.");
        expect(brickIdeaWords("think", LL)).toBe("Help me think something through.");
    });

    it("sends nothing for a tap that is not one of its ideas", () => {
        const LL = i18nObject("en-US");
        expect(brickIdeaWords("", LL)).toBeUndefined();
        expect(brickIdeaWords("ideas", LL)).toBeUndefined();
        expect(brickIdeaWords("order-a-pizza", LL)).toBeUndefined();
    });

    it("falls back to the English words in a language that has none yet", () => {
        const LL = i18nObject("fr-FR");
        expect(brickHello("Brick", LL, "Khalid")).toContain("Hi Khalid, I'm Brick");
        expect(brickStartersCard(LL).title).toBe("Where shall we start?");
    });
});
