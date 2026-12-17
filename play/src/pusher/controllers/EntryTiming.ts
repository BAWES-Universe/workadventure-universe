import type { Response } from "express";

type Step = "token" | "identity" | "renewal" | "access" | "redirect" | "metadata" | "script";

/** Only a fixed step name and milliseconds. Never pass a URL, a provider response or an identifier. */
export async function timeEntry<T>(res: Response, step: Step, run: () => T | Promise<T>): Promise<T> {
    const start = performance.now();
    try {
        return await run();
    } finally {
        // A redirect can finish before the shared script is ready.
        if (!res.headersSent && !res.destroyed) {
            res.append?.("Server-Timing", `${step};dur=${(performance.now() - start).toFixed(1)}`);
        }
    }
}
