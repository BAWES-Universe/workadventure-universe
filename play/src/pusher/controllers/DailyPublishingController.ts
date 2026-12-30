import axios, { isAxiosError } from "axios";
import type { Request } from "express";
import { z } from "zod";
import { ADMIN_API_TOKEN, ADMIN_API_URL } from "../enums/EnvironmentVariable";
import type { ResponseWithUserIdentifier } from "../middlewares/Authenticated";
import { authenticated } from "../middlewares/Authenticated";
import { PerUserRateLimiter } from "../services/LinkPreviewService";
import { BaseHttpController } from "./BaseHttpController";

// Same figures as Orbit and the editor's own limits (front/Artifacts/DailyPublishing/limits.ts); a test keeps them equal.
export const NOTE_MAX = 2200;
export const WHY_MAX = 280;

// The same figure as the artifact routes, counted apart so that writing a day never eats into opening a page.
const MAX_REQUESTS_PER_USER_PER_MINUTE = 120;
const rateLimiter = new PerUserRateLimiter(MAX_REQUESTS_PER_USER_PER_MINUTE, 60_000);

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const item = z.object({
    artifactId: z.string(),
    version: z.number().int().positive(),
    title: z.string(),
    kind: z.string(),
    makerName: z.string(),
});
const progress = z.object({ streak: z.number(), points: z.number().nullable() });
const named = z.object({ id: z.string(), name: z.string() });
const note = z.object({ date, note: z.string().max(NOTE_MAX) });
const day = z.object({ date, items: z.array(item.extend({ teamCopyId: z.string().optional() })) });
const personalDay = day.extend({
    note: z.string().optional(),
    items: z.array(item.extend({ teamCopyId: z.string().optional(), canPin: z.boolean().optional() })),
});
const pins = z.object({ pins: z.array(item.extend({ why: z.string() })) });
const local = z.object({ timeZone: z.string().min(1) });

// Keep the request and response allowlists separate for each audience. Team days never include learning notes.
// Only the signed-in person's own response may return the full calendar.
const routes = {
    me: {
        body: local.strict(),
        answer: progress.merge(pins).extend({
            userId: z.string().optional(),
            today: date,
            doneToday: z.boolean(),
            days: z.array(personalDay),
            week: z.array(date),
            teams: z.array(named),
        }),
    },
    team: {
        body: local.extend({ teamId: z.string().min(1) }).strict(),
        answer: z.object({
            teamId: z.string(),
            today: date,
            members: z.array(named.merge(progress).extend({ days: z.array(day) })),
        }),
    },
    note: { body: local.merge(note).strict(), answer: note },
    pin: {
        body: local
            .extend({
                artifactId: z.string().uuid(),
                version: z.number().int().positive(),
                why: z.string().max(WHY_MAX).nullable(),
            })
            .strict(),
        answer: pins,
    },
    profile: { body: z.object({ userId: z.string().min(1) }).strict(), answer: pins },
};

/** Reads and personal edits only. A browser request cannot create a publish event or award a day. */
export class DailyPublishingController extends BaseHttpController {
    protected routes(): void {
        for (const [action, { body, answer }] of Object.entries(routes)) {
            this.app.post(
                `/daily-publishing/${action}`,
                authenticated,
                async (req: Request, res: ResponseWithUserIdentifier) => {
                    res.setHeader("Cache-Control", "private, no-store");
                    const identifier = res.userIdentifier;
                    if (!identifier || (!res.isLogged && action !== "profile")) {
                        res.status(401).json({ error: "unauthorized" });
                        return;
                    }
                    if (!rateLimiter.take(identifier)) {
                        res.status(429).json({ error: "too_many_requests" });
                        return;
                    }
                    const input = body.safeParse(req.body);
                    if (!input.success) {
                        res.status(400).json({ error: "invalid_request" });
                        return;
                    }
                    if (!ADMIN_API_URL || !ADMIN_API_TOKEN) {
                        res.status(503).json({ error: "unavailable" });
                        return;
                    }
                    const payload =
                        action === "profile" ? input.data : { ...input.data, person: { signedIn: true, identifier } };
                    try {
                        const response = await axios.post<unknown>(
                            `${ADMIN_API_URL}/api/daily-publishing/${action}`,
                            payload,
                            { headers: { Authorization: ADMIN_API_TOKEN }, maxRedirects: 0, timeout: 10_000 }
                        );
                        res.json(answer.parse(response.data));
                    } catch (error) {
                        // Never forward an upstream error body or log the credential, identifier or note.
                        const status = isAxiosError(error) ? error.response?.status : undefined;
                        if (status && status >= 400 && status < 500) {
                            res.status(status).json({ error: "refused" });
                            return;
                        }
                        res.status(502).json({ error: "unavailable" });
                    }
                }
            );
        }
    }
}
