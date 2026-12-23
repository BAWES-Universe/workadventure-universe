import { describe, expect, it } from "vitest";
import { CARD_WORK_MAX, parseCardChoices, parseVisitorCard, toggleWork } from "../BrickCardInfo";

describe("a visiting Brick's card", () => {
    it("reads what Orbit answers, and shows at most three pieces", () => {
        const piece = (id: string) => ({ id, title: `T ${id}`, kind: "app" });
        const card = parseVisitorCard({
            description: " Makes music ",
            tryFirst: "  ",
            work: [piece("a"), { title: "no id" }, piece("b"), piece("c"), piece("d")],
        });
        expect(card?.description).toBe("Makes music");
        expect(card?.tryFirst).toBeNull();
        expect(card?.work.map((one) => one.id)).toEqual(["a", "b", "c"]);
        expect(parseVisitorCard({ error: "Not found" })).toBeUndefined();
    });

    it("treats a piece it cannot place as not published", () => {
        const choices = parseCardChoices({
            tryFirst: "Make a loop",
            work: ["a"],
            pieces: [
                { id: "a", title: "A", kind: "app", shared: "link" },
                { id: "b", title: "B", kind: "app", shared: "everyone" },
            ],
        });
        expect(choices?.pieces.map((one) => one.shared)).toEqual(["link", "private"]);
        expect(parseCardChoices({ work: [] })).toBeUndefined();
    });

    it("takes a pick off, and adds one only while there is room", () => {
        expect(toggleWork(["a"], "a")).toEqual([]);
        expect(toggleWork(["a"], "b")).toEqual(["a", "b"]);
        const full = ["a", "b", "c"];
        expect(full).toHaveLength(CARD_WORK_MAX);
        expect(toggleWork(full, "d")).toEqual(full);
    });
});
