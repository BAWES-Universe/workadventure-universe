import { describe, expect, it, vi } from "vitest";
import { failureCode, keepAllowlisted, reportFailure, setFailureSender } from "../src/ReportFailure";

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

    it("sends no stack at all when there is none of ours to send", () => {
        const send = vi.fn();
        setFailureSender(send);
        reportFailure("back/Test", "Nothing was thrown");
        const [sent] = send.mock.calls[0] as [Error];
        expect(sent.stack).toBe("OurFailure: back/Test: Nothing was thrown (no_error_object)");
    });

    it("never throws when sending fails", () => {
        setFailureSender(() => {
            throw new Error("down");
        });
        expect(() => reportFailure("back/Test", "Down")).not.toThrow();
    });

    /** All that a report with these tags leaves with, when it was handed in with nothing else worth keeping. */
    const rebuilt = (area = "unknown") => ({
        level: "error",
        fingerprint: ["our-failure", area, "unknown", "unknown"],
        tags: { area, step: "unknown", code: "unknown", report: "allowlisted" },
        extra: { heldSinceLast: 0 },
        contexts: {},
        exception: {
            values: [
                {
                    type: "OurFailure",
                    value: `${area}: unknown (unknown)`,
                    mechanism: { type: "generic", handled: true },
                },
            ],
        },
    });

    it("drops what Sentry collected around such a report and leaves other events alone", () => {
        const report = { tags: { report: "allowlisted" }, breadcrumbs: [1], request: {}, user: {}, extra: { x: 1 } };
        expect(keepAllowlisted(report)).toEqual(rebuilt());
        expect(keepAllowlisted({ breadcrumbs: [1] })).toEqual({ breadcrumbs: [1] });
    });

    it("removes what a request put on the event: its address, who asked and their room", () => {
        const event = {
            tags: { report: "allowlisted", area: "a", userUuid: "sara@example.com", roomId: "r" },
            transaction: "GET /user/sara@example.com",
            server_name: "host",
        };
        expect(keepAllowlisted(event)).toEqual(rebuilt("a"));
    });

    it("takes no frame from a message, even one changed after the stack was read, and no key as a code", () => {
        const send = vi.fn();
        setFailureSender(send);
        const error = new Error(
            "refused\n    at sara@example.com (secret.js:1:1)\n    at /home/sara@example.com/secret.js:1:1\n    at /chat/sara-lives-at-12-main-street-0551234567.js:1:1\n    at node:sara-lives-at-12-main-street-0551234567:1:1"
        );
        const read = error.stack;
        error.message = "refused";
        expect(read).toContain("secret.js:1:1");
        reportFailure("back/Test", "Frames", error);
        const [sent] = send.mock.calls[0] as [Error];
        expect(sent.stack).not.toMatch(/secret|sara/);
        expect(sent.stack).not.toContain("node_modules");
        expect(failureCode({ code: "sk-live-abc123", name: "Error" })).toBe("Error");
        expect(failureCode({ code: "ERR_BAD_REQUEST", response: { status: 404 } })).toBe("http_404");
        expect(failureCode({ name: "Agent37Unreached" })).toBe("Agent37Unreached");
        for (const code of ["42P01", "3D000", "2BP01", "0A000", "XX000"]) expect(failureCode({ code })).toBe(code);
        expect(failureCode({ code: "hunter", name: "Error" })).toBe("Error");
        for (const code of ["forbidden", "not_found"]) expect(failureCode({ code })).toBe(code);
    });
});

describe("when the list of held reports is full", () => {
    it("makes room one window at a time: the open ones and their counts stay", () => {
        const now = vi.spyOn(Date, "now").mockReturnValue(5_000_000_000);
        const send = vi.fn();
        setFailureSender(send);
        for (let i = 0; i < 1_000; i++) reportFailure("back/Full", `Step ${i}`);
        reportFailure("back/Full", "Step 999");
        reportFailure("back/Full", "One more"); // full: only the oldest goes
        send.mockClear();
        reportFailure("back/Full", "Step 999");
        reportFailure("back/Full", "Step 1");
        expect(send).not.toHaveBeenCalled();
        reportFailure("back/Full", "Step 0");
        expect(send).toHaveBeenCalledTimes(1);
        now.mockReturnValue(5_000_000_000 + 10 * 60_000);
        reportFailure("back/Full", "Step 999");
        expect(send.mock.calls[1][1]).toMatchObject({ extra: { heldSinceLast: 2 } });
        now.mockRestore();
    });
});
