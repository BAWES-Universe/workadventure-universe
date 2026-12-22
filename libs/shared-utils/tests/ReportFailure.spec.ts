import { describe, expect, it, vi } from "vitest";
import { keepAllowlisted, reportFailure, setFailureSender } from "../src/ReportFailure";

describe("the report of one of our own failures", () => {
    it("sends the place, a code and our frames, never the error's words, once in ten minutes", () => {
        const send = vi.fn();
        setFailureSender(send);
        const error = Object.assign(new Error("token abc123 refused for sara@example.com"), { code: 14 });
        reportFailure("back/Test", "Could not join", error);
        reportFailure("back/Test", "Could not join", error);
        expect(send).toHaveBeenCalledTimes(1);
        const [sent, context] = send.mock.calls[0] as [Error, { tags: { report: string } }];
        expect(sent.message).toBe("back/Test: Could not join (code_14)");
        expect(context.tags.report).toBe("allowlisted");
        expect(`${sent.stack} ${JSON.stringify(context)}`).not.toMatch(/abc123|sara@example/);
    });

    it("never throws when sending fails", () => {
        setFailureSender(() => {
            throw new Error("down");
        });
        expect(() => reportFailure("back/Test", "Down")).not.toThrow();
    });

    it("drops what Sentry collected around such a report and leaves other events alone", () => {
        const report = { tags: { report: "allowlisted" }, breadcrumbs: [1], request: {}, user: {}, extra: { x: 1 } };
        expect(keepAllowlisted(report)).toEqual({
            tags: { report: "allowlisted" },
            extra: { heldSinceLast: 0 },
            contexts: {},
        });
        expect(keepAllowlisted({ breadcrumbs: [1] })).toEqual({ breadcrumbs: [1] });
    });
});
