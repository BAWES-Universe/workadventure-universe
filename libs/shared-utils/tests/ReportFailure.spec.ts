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

    it("removes what a request put on the event: its address, who asked and their room", () => {
        const event = {
            tags: { report: "allowlisted", area: "a", userUuid: "sara@example.com", roomId: "r" },
            transaction: "GET /user/sara@example.com",
            server_name: "host",
        };
        expect(keepAllowlisted(event)).toEqual({
            tags: { report: "allowlisted", area: "a" },
            extra: { heldSinceLast: 0 },
            contexts: {},
        });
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
