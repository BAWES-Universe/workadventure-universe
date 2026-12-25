/** The review card as both sides read it: written one way, read strictly, anything odd shows as plain words instead. */
import { describe, expect, it } from "vitest";
import {
    REVIEW_PROBLEMS_MAX,
    parseReviewCard,
    parseReviewStop,
    reviewLine,
    reviewStopContent,
    type ReviewCard,
} from "../../src/ReviewCard";

const card: ReviewCard = {
    v: 1,
    card: "finished",
    review: "rev_1",
    file: { name: "review-pack.zip", bytes: 2_400_000, archive: true },
    state: "finished",
    found: 12,
    readHere: 11,
    reviewed: 11,
    cantRead: [{ name: "Salaries.xlsx", reason: "locked" }],
    cantReadMore: 0,
    flagged: 2,
    toLook: 2,
    notYet: [],
    notYetMore: 0,
    problems: [
        { file: "b.pdf", path: "contracts/b.pdf", text: "no sign-off date", page: 4 },
        { file: "Prices.xlsx", path: "Prices.xlsx", text: "tab Q3 is empty", tab: 3, onComputer: true },
    ],
    problemsMore: 0,
};

describe("a review card", () => {
    it("is read back exactly as written", () => {
        expect(parseReviewCard(JSON.parse(JSON.stringify(card)))).toEqual(card);
    });

    it("is not believed when any part is not as written", () => {
        for (const odd of [
            null,
            "card",
            { ...card, v: 2 },
            { ...card, card: "other" },
            { ...card, state: "done" },
            { ...card, review: "a b" },
            { ...card, found: -1 },
            { ...card, flagged: undefined },
            { ...card, toLook: -1 },
            { ...card, reviewed: 1.5 },
            { ...card, file: { name: "", bytes: 1, archive: false } },
            { ...card, cantRead: [{ name: "x", reason: "because" }] },
            { ...card, problems: [{ file: "a", text: "no path" }] },
            { ...card, problems: Array.from({ length: REVIEW_PROBLEMS_MAX + 1 }, () => card.problems[0]) },
        ]) {
            expect(parseReviewCard(odd)).toBeUndefined();
        }
    });

    it("keeps every word on one line with no hidden marks, and drops a place that is not a page or a tab", () => {
        const read = parseReviewCard({
            ...card,
            problems: [{ file: "a‮fdp.exe", path: "a", text: "one\ntwo", page: 0, tab: -3 }],
        });
        expect(read?.problems[0]).toEqual({ file: "a fdp.exe", path: "a", text: "one two" });
        expect(Array.from(reviewLine("x".repeat(400)))).toHaveLength(150);
    });
});

describe("a Stop tap", () => {
    it("carries the review and the card, never words", () => {
        const content = reviewStopContent("rev_1", "$card");
        expect(content).toEqual({
            v: 1,
            review: "rev_1",
            "m.relates_to": { rel_type: "m.reference", event_id: "$card" },
        });
        expect(parseReviewStop(content)).toEqual({ review: "rev_1", cardEventId: "$card" });
    });

    it("is ignored when it is not one", () => {
        expect(parseReviewStop({ v: 1 })).toBeUndefined();
        expect(parseReviewStop({ v: 2, review: "rev_1" })).toBeUndefined();
        expect(parseReviewStop({ v: 1, review: "../x" })).toBeUndefined();
        expect(parseReviewStop(undefined)).toBeUndefined();
    });
});
