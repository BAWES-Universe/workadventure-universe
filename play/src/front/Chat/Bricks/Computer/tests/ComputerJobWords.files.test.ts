import { describe, expect, it } from "vitest";
import { parseComputerJob } from "../BrickComputer";
import { stepLine } from "../ComputerJobWords";

const words = {
    chat: {
        brick: {
            computer: {
                gettingReady: () => "getting it ready",
                stepOf: ({ done, total }: { done: number; total: number }) => `step ${done} of ${total}`,
                withFiles: ({ count }: { count: number }) => `with ${count} ${count === 1 ? "file" : "files"}`,
            },
        },
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
} as any;

const row = {
    id: "j1",
    title: "Check the budget",
    status: "running",
    stepDone: 2,
    stepTotal: 4,
    stepLabel: "Open Budget 2019.doc",
};

describe("a computer job started with a chat file", () => {
    it("reads the names of its files from Orbit, plain words only and a few at most", () => {
        expect(parseComputerJob({ ...row, files: ["Budget 2019.doc"] })?.files).toEqual(["Budget 2019.doc"]);
        expect(parseComputerJob({ ...row, files: ["a", "b", "c", "d", "e", "f"] })?.files).toHaveLength(4);
        expect(parseComputerJob({ ...row, files: [{ name: "x" }, 5, "  ", null] })?.files).toBeUndefined();
        expect(parseComputerJob({ ...row, files: "nope" })?.files).toBeUndefined();
        expect(parseComputerJob(row)?.files).toBeUndefined();
    });

    it("says it between what the computer is doing and where it is", () => {
        const job = parseComputerJob({ ...row, files: ["Budget 2019.doc"] })!;
        expect(stepLine(words, job)).toBe("Open Budget 2019.doc · with 1 file · step 2 of 4");
        expect(stepLine(words, parseComputerJob({ ...row, files: ["a", "b"] })!)).toBe(
            "Open Budget 2019.doc · with 2 files · step 2 of 4"
        );
    });

    it("keeps the bar as it was for a job with no file", () => {
        expect(stepLine(words, parseComputerJob(row)!)).toBe("Open Budget 2019.doc · step 2 of 4");
        expect(stepLine(words, parseComputerJob({ ...row, stepLabel: null })!)).toBe("step 2 of 4");
        expect(stepLine(words, parseComputerJob({ ...row, stepLabel: null, stepTotal: null, stepDone: 0 })!)).toBe(
            "getting it ready"
        );
    });

    it("says the file even before the computer knows its steps", () => {
        expect(
            stepLine(words, parseComputerJob({ ...row, stepLabel: null, stepTotal: null, stepDone: 0, files: ["a"] })!)
        ).toBe("getting it ready · with 1 file");
    });
});
