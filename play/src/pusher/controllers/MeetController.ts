import type { Application, Request, Response } from "express";
import * as Sentry from "@sentry/node";
import Debug from "debug";
import { z } from "zod";
import { MEET_API_PREFIX } from "@workadventure/shared-utils/src/Meet/meet";
import { jwtTokenManager } from "../services/JWTTokenManager";
import { describeError } from "../services/SafeErrorLog";
import { clientAddress } from "../services/Meet/clientAddress";
import type { MeetCalls } from "../services/Meet/MeetCalls";
import { MeetRefusedError } from "../services/Meet/MeetCalls";
import { BaseHttpController } from "./BaseHttpController";

const debug = Debug("pusher:requests");

const STATUS_OF = { not_found: 404, full: 409, too_many: 429 } as const;

const code = z.string().min(1).max(64);
const secret = z.string().min(1).max(64);
const epoch = z.number().int().optional();

const Link = z.object({ code });
const Knock = z.object({ code, name: z.string().max(400).optional(), secret: secret.optional() });
const GuestState = z.object({ code, secret, epoch });
const Leave = z.object({ code, secret });
const HostState = z.object({ code, epoch });
const HostGuest = z.object({ code, guestId: z.string().min(1).max(64) });

export interface MeetControllerDependencies {
    /** Undefined when this server has no media server: there is then no "Meet now". */
    calls: MeetCalls | undefined;
    /** The name a signed-in person is playing under, or undefined when they are not in the game. */
    playerNameOf(identifier: string): string | undefined;
}

/**
 * The routes of calls joined from a private link ("Meet now", see MeetCalls).
 *
 * The guest's routes take no sign-in: what they show is the host's name, to someone who has the link, and nothing else
 * until the host lets them in; how often an address may ask to join is limited. The host's routes need the sign-in token of an account, and only ever reach that
 * account's own call. Everything is a POST with the codes in the body, so they are not written into access logs, and
 * nothing is authorized by a cookie, so another site cannot act for anyone.
 */
export class MeetController extends BaseHttpController {
    constructor(app: Application, private readonly deps: MeetControllerDependencies) {
        super(app);
        // The dependencies are set after super() has run, so the routes are declared here, not from routes()
        this.declare();
    }

    routes(): void {}

    private declare(): void {
        this.guestRoute("link", Link, (calls, body) => calls.link(body.code));
        this.guestRoute("knock", Knock, (calls, body, address) =>
            calls.knock(body.code, body.name, body.secret, address)
        );
        this.guestRoute("guest", GuestState, (calls, body, address) =>
            calls.guestState(body.code, body.secret, body.epoch, address)
        );
        this.guestRoute("leave", Leave, (calls, body) => calls.leave(body.code, body.secret));

        this.route("host/create", z.object({}), async (calls, _body, req, res) => {
            const identifier = this.account(req, res);
            if (identifier === undefined) return undefined;
            const name = this.deps.playerNameOf(identifier);
            if (name === undefined) {
                res.status(403).json({ error: "not_in_game" });
                return undefined;
            }
            return calls.create({ identifier, name });
        });
        this.hostRoute("host/state", HostState, (calls, who, body) => calls.hostState(body.code, who, body.epoch));
        this.hostRoute("host/admit", HostGuest, (calls, who, body) => calls.admit(body.code, who, body.guestId));
        this.hostRoute("host/decline", HostGuest, (calls, who, body) => calls.decline(body.code, who, body.guestId));
        this.hostRoute("host/decline-all", Link, (calls, who, body) => calls.declineAll(body.code, who));
        this.hostRoute("host/remove", HostGuest, (calls, who, body) => calls.remove(body.code, who, body.guestId));
        this.hostRoute("host/end", Link, (calls, who, body) => calls.end(body.code, who));
    }

    private guestRoute<T>(
        path: string,
        schema: z.ZodType<T>,
        action: (calls: MeetCalls, body: T, address: string) => unknown
    ): void {
        this.route(path, schema, (calls, body, req) =>
            action(calls, body, clientAddress(req.socket.remoteAddress, req.header("x-forwarded-for")))
        );
    }

    private hostRoute<T>(
        path: string,
        schema: z.ZodType<T>,
        action: (calls: MeetCalls, identifier: string, body: T) => unknown
    ): void {
        this.route(path, schema, (calls, body, req, res) => {
            const identifier = this.account(req, res);
            return identifier === undefined ? undefined : action(calls, identifier, body);
        });
    }

    private route<T>(
        path: string,
        schema: z.ZodType<T>,
        action: (calls: MeetCalls, body: T, req: Request, res: Response) => unknown
    ): void {
        this.app.post(`/${MEET_API_PREFIX}${path}`, async (req: Request, res: Response) => {
            // Never the body: it holds the link's code and the guest's secret
            debug(`MeetController => [${req.method}] /${MEET_API_PREFIX}${path} — Time: ${Date.now()}`);
            res.setHeader("Cache-Control", "no-store");
            const calls = this.deps.calls;
            if (!calls) {
                res.status(404).json({ error: "not_available" });
                return;
            }
            const body = schema.safeParse(req.body ?? {});
            if (!body.success) {
                res.status(400).json({ error: "bad_request" });
                return;
            }
            try {
                const answer = await action(calls, body.data, req, res);
                if (!res.headersSent) res.status(200).json(answer ?? {});
            } catch (error) {
                if (error instanceof MeetRefusedError) {
                    // RFC 6585: too many requests, and when to come back
                    if (error.reason === "too_many") res.setHeader("Retry-After", "60");
                    res.status(STATUS_OF[error.reason]).json({ error: error.reason });
                    return;
                }
                Sentry.captureException(error);
                console.error(`Meet: ${path} failed`, error);
                res.status(503).json({ error: "unavailable" });
            }
        });
    }

    /** The account behind the request's sign-in token. A guest or a bot cannot make or run a call. */
    private account(req: Request, res: Response): string | undefined {
        const token = req.header("authorization");
        if (token) {
            try {
                const data = jwtTokenManager.verifyJWTToken(token);
                if (data.accessToken && !data.tags?.includes("bot")) return data.identifier;
                res.status(403).json({ error: "sign_in" });
                return undefined;
            } catch (error) {
                console.info(`Meet: invalid token: ${describeError(error)}`);
            }
        }
        res.status(401).json({ error: "sign_in" });
        return undefined;
    }
}
