import { describe, expect, it } from "vitest";
import { BrickStage, type StageInput } from "../brickStage";

const quiet: StageInput = { waiting: false, talking: false, quietSeq: 0, cueSeq: 0 };
const BLINK_AFTER = 7000;

describe("which moment a Brick's tile is in", () => {
    it("rests, and needs no frame until its rare blink", () => {
        const stage = new BrickStage(quiet, 0, BLINK_AFTER);
        expect(stage.frame(0)).toMatchObject({ kind: "rest", blink: false });
        expect(stage.nextChange(0)).toBe(BLINK_AFTER);
        expect(stage.frame(BLINK_AFTER)).toMatchObject({ kind: "rest", blink: true });
        expect(stage.nextChange(BLINK_AFTER)).toBeGreaterThan(0);
        // After the blink the next one is far off again
        expect(stage.frame(BLINK_AFTER + 200).blink).toBe(false);
        expect(stage.nextChange(BLINK_AFTER + 200)).toBeGreaterThan(5000);
    });

    it("blinks at a different time for each Brick", () => {
        const a = new BrickStage(quiet, 0, 5500);
        const b = new BrickStage(quiet, 0, 9100);
        expect(a.nextChange(0)).not.toBe(b.nextChange(0));
    });

    it("shows the work while a step runs, and moves until it stops", () => {
        const stage = new BrickStage(quiet, 0, BLINK_AFTER);
        stage.update({ ...quiet, work: "search" }, 100);
        expect(stage.frame(600)).toMatchObject({ kind: "search", age: 0.5 });
        expect(stage.nextChange(600)).toBe(0);
        stage.update(quiet, 3000);
        expect(stage.frame(3000).kind).toBe("rest");
    });

    it("plays a cue once, then rests", () => {
        const stage = new BrickStage(quiet, 0, BLINK_AFTER);
        stage.update({ ...quiet, cue: "hop", cueFace: "cheeky", cueSeq: 1 }, 1000);
        expect(stage.frame(1100)).toMatchObject({ kind: "hop", face: "cheeky" });
        expect(stage.nextChange(1100)).toBe(0);
        expect(stage.frame(1000 + 1400).kind).toBe("rest");
    });

    it("plays the same cue again for the next reply", () => {
        const stage = new BrickStage(quiet, 0, BLINK_AFTER);
        stage.update({ ...quiet, cue: "up", cueSeq: 1 }, 1000);
        expect(stage.frame(1100).age).toBeCloseTo(0.1);
        stage.update({ ...quiet, cue: "up", cueSeq: 2 }, 1500);
        expect(stage.frame(1600).age).toBeCloseTo(0.1);
    });

    it("does not play a cue that was already there when the tile was drawn", () => {
        const stage = new BrickStage({ ...quiet, cue: "confetti", cueSeq: 4 }, 0, BLINK_AFTER);
        stage.update({ ...quiet, cue: "confetti", cueSeq: 4 }, 10);
        expect(stage.frame(20).kind).toBe("rest");
    });

    it("lets work win over a cue, and a cue win over a waiting card", () => {
        const stage = new BrickStage(quiet, 0, BLINK_AFTER);
        stage.update({ ...quiet, waiting: true }, 0);
        expect(stage.frame(100).kind).toBe("waiting");
        stage.update({ ...quiet, waiting: true, cue: "concern", cueSeq: 1 }, 200);
        expect(stage.frame(300).kind).toBe("concern");
        stage.update({ ...quiet, waiting: true, cue: "concern", cueSeq: 1, work: "read" }, 400);
        expect(stage.frame(500).kind).toBe("read");
        stage.update({ ...quiet, waiting: true, cue: "concern", cueSeq: 1 }, 600);
        // The concern look finished its two seconds meanwhile or still runs: either way the waiting look comes back
        expect(["concern", "waiting"]).toContain(stage.frame(600).kind);
        expect(stage.frame(5000).kind).toBe("waiting");
    });

    it("holds the waiting look without drawing again once it settled, until the state changes", () => {
        const stage = new BrickStage(quiet, 0, BLINK_AFTER);
        stage.update({ ...quiet, waiting: true }, 0);
        expect(stage.nextChange(50)).toBe(0);
        expect(stage.nextChange(500)).toBe(Infinity);
        expect(stage.frame(60_000).kind).toBe("waiting");
        stage.update(quiet, 61_000);
        expect(stage.frame(61_000).kind).toBe("rest");
    });

    it("holds a steady speaking pose, and ends it at once when someone speaks over the voice", () => {
        const stage = new BrickStage(quiet, 0, BLINK_AFTER);
        stage.update({ ...quiet, talking: true }, 0);
        expect(stage.frame(10).kind).toBe("talk");
        expect(stage.nextChange(10)).toBe(Infinity);
        stage.update({ ...quiet, talking: true, quietSeq: 1 }, 2000);
        expect(stage.frame(2000).kind).toBe("rest");
        // Still hushed while the voice is still on, and ready again once it has stopped
        stage.update({ ...quiet, talking: true, quietSeq: 1 }, 2100);
        expect(stage.frame(2100).kind).toBe("rest");
        stage.update({ ...quiet, quietSeq: 1 }, 2200);
        stage.update({ ...quiet, talking: true, quietSeq: 1 }, 3000);
        expect(stage.frame(3000).kind).toBe("talk");
    });

    it("does not replay an old moment when it is looked at again after a long time", () => {
        const stage = new BrickStage(quiet, 0, BLINK_AFTER);
        stage.update({ ...quiet, cue: "confetti", cueSeq: 1 }, 1000);
        // The tab was hidden for a minute: nothing was drawn, and what comes back is the present
        expect(stage.frame(61_000).kind).toBe("rest");
    });
});
