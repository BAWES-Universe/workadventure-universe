import { describe, expect, it } from "vitest";
import { ONE_SHOT_SECONDS, performBrick } from "../brickMotion";

describe("what the Brick does", () => {
    it("shows the exact resting picture, with a blink only when asked", () => {
        expect(performBrick({ kind: "rest" })).toMatchObject({ x: 0, h: 0, face: "original", blink: false, fx: [] });
        expect(performBrick({ kind: "rest", blink: true }).blink).toBe(true);
    });

    it("leads the work prop with the eyes, and keeps the body on the ground", () => {
        for (const kind of ["search", "read", "write"] as const) {
            for (const age of [0, 0.3, 0.7, 1.1, 2.2]) {
                const pose = performBrick({ kind, age });
                expect(pose.prop?.name).toBe({ search: "lens", read: "book", write: "pen" }[kind]);
                expect(pose.face).toBe("focus");
                expect(pose.h).toBe(0);
                expect(pose.x).toBe(0);
            }
        }
    });

    it("moves only by whole pixels", () => {
        for (const kind of [
            "search",
            "read",
            "write",
            "waiting",
            "up",
            "hop",
            "confetti",
            "concern",
            "upset",
        ] as const) {
            for (let age = 0; age < 2.5; age += 0.05) {
                const p = performBrick({ kind, age, face: "puzzled" });
                for (const value of [p.x, p.h, p.dx, p.dy]) expect(Number.isInteger(value)).toBe(true);
                for (const bit of p.fx) {
                    expect(Number.isInteger(bit.x)).toBe(true);
                    expect(Number.isInteger(bit.y)).toBe(true);
                }
                // Nothing is ever rotated or scaled
                expect(p).not.toHaveProperty("r");
                expect(p).not.toHaveProperty("sx");
            }
        }
    });

    it("hops once, higher on a big tile, and is back on the ground after it", () => {
        const peak = (small: boolean) =>
            Math.max(...Array.from({ length: 140 }, (_, i) => performBrick({ kind: "hop", age: i / 100, small }).h));
        expect(peak(false)).toBe(10);
        expect(peak(true)).toBe(7);
        expect(performBrick({ kind: "hop", age: ONE_SHOT_SECONDS.hop! + 0.01 }).h).toBe(0);
        expect(performBrick({ kind: "hop", age: ONE_SHOT_SECONDS.hop! + 0.01 }).face).toBe("original");
    });

    it("throws confetti only for a celebration, and none on a small tile", () => {
        const some = (kind: "hop" | "confetti", small: boolean) =>
            Array.from({ length: 140 }, (_, i) => performBrick({ kind, age: i / 100, small }).fx.length).some(
                (n) => n > 0
            );
        expect(some("confetti", false)).toBe(true);
        expect(some("confetti", true)).toBe(false);
        expect(some("hop", false)).toBe(false);
    });

    it("gives a calm concern, with no hop and no confetti", () => {
        for (let age = 0; age < 2.2; age += 0.1) {
            const pose = performBrick({ kind: "concern", age });
            expect(pose.h).toBe(0);
            expect(pose.fx).toEqual([]);
        }
        expect(performBrick({ kind: "concern", age: 0.5 }).face).toBe("worried");
    });

    it("shows the person's upset mood as a small change of the eyes, no bounce", () => {
        for (const face of ["puzzled", "worried", "unimpressed", "annoyed"]) {
            const pose = performBrick({ kind: "upset", age: 0.5, face });
            expect(pose.face).toBe(face);
            expect(pose.h).toBe(0);
        }
    });

    it("lifts its eyes first when it looks up, then settles", () => {
        expect(performBrick({ kind: "up", age: 0.3 })).toMatchObject({ face: "open", dy: -2, h: 0 });
        expect(performBrick({ kind: "up", age: 0.95 }).face).toBe("original");
    });

    it("holds the waiting look and the speaking pose steady", () => {
        expect(performBrick({ kind: "waiting", age: 1 })).toEqual(performBrick({ kind: "waiting", age: 50 }));
        expect(performBrick({ kind: "talk", age: 1 })).toEqual(performBrick({ kind: "talk", age: 50 }));
    });
});
