/** Reports given up on are kept for the send at stop, the newest of them only. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { USAGE_REPORTS_KEPT, USAGE_REPORT_AGAIN_MS, UsageReports } from "../ai/UsageReports";

describe("usage reports given up on", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("are kept for the send at stop up to a number, the newest ones", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.useFakeTimers();
        const reports = new UsageReports();
        let away = true;
        const sent: number[] = [];
        for (let report = 0; report < USAGE_REPORTS_KEPT + 2; report++) {
            void reports.send(async () => {
                if (!away) sent.push(report);
                return !away;
            }, () => undefined);
        }
        await vi.advanceTimersByTimeAsync(USAGE_REPORT_AGAIN_MS.reduce((sum, ms) => sum + ms, 0));
        away = false;
        await reports.sendUnconfirmed();
        expect(sent).toHaveLength(USAGE_REPORTS_KEPT);
        expect(sent[0]).toBe(2);
        expect(sent.at(-1)).toBe(USAGE_REPORTS_KEPT + 1);
    });
});
