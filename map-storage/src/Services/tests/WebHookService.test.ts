import * as Sentry from "@sentry/node";
import { describe, expect, it, vi } from "vitest";
import { WebHookService } from "../WebHookService";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));
vi.mock("../../Enum/EnvironmentVariable", () => ({ WEB_HOOK_API_TOKEN: "Bearer webhook-token-value" }));

describe("WebHookService", () => {
    it("reports a failed call without its Authorization header", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);

        // Nothing listens on port 1: the call fails, and axios keeps the request, headers included, on the error.
        new WebHookService("http://127.0.0.1:1/hook").callWebHook("play.example.test", "a.wam", "update");

        const captureException = vi.mocked(Sentry.captureException);
        await vi.waitFor(() => expect(captureException).toHaveBeenCalledTimes(1));
        const report = String(captureException.mock.calls[0]?.[0]);
        expect(report).toContain("Error while calling webhook: ");
        expect(report).toContain("Domain: play.example.test, mapPath: a.wam, action: update");
        expect(report).not.toContain("webhook-token-value");
    });
});
