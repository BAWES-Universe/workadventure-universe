import { z } from "zod";
import type { Request, Response } from "express";
import { json } from "express";
import Debug from "debug";
import { PICTURE_EDIT_TYPE, pictureChange } from "../../common/ArtifactPictures";
import { galleryRequest } from "../../common/SavedGallery";
import { browseRoutes, memberRoutes } from "../../common/Discover";
import { libraryRoutes } from "../../common/Library";
import type { ResponseWithUserIdentifier } from "../middlewares/Authenticated";
import { authenticated } from "../middlewares/Authenticated";
import { PerUserRateLimiter } from "../services/LinkPreviewService";
import {
    ArtifactsError,
    artifactsService,
    CHANGE_SCOPES,
    mayMeasure,
    OPEN_SCOPES,
    RenderToken,
} from "../services/ArtifactsService";
import type { ArtifactPayRequest, ArtifactViewer } from "../services/ArtifactsService";
import { socketManager } from "../services/SocketManager";
import { isBubbleSpaceName } from "../services/SpaceJoinPolicy";
import { proxySeenAddress } from "../services/ProxySeenAddress";
import { BaseHttpController } from "./BaseHttpController";

const debug = Debug("pusher:requests");

const MAX_ARTIFACT_REQUESTS_PER_USER_PER_MINUTE = 120;
const artifactRateLimiter = new PerUserRateLimiter(MAX_ARTIFACT_REQUESTS_PER_USER_PER_MINUTE, 60_000);
/** Cards ask for their pictures as they scroll by: counted apart, so a long scroll never leaves Open refused. */
const pictureRateLimiter = new PerUserRateLimiter(MAX_ARTIFACT_REQUESTS_PER_USER_PER_MINUTE, 60_000);

// Same policy, separate bucket: reporting a render must never eat into opens, publishing or payments.
const renderRateLimiter = new PerUserRateLimiter(MAX_ARTIFACT_REQUESTS_PER_USER_PER_MINUTE, 60_000);
const RenderBody = z.object({ renderToken: RenderToken }).strict();

// Dropped measurements must never use up the person's opening or sharing requests.
const impressionLimiter = new PerUserRateLimiter(MAX_ARTIFACT_REQUESTS_PER_USER_PER_MINUTE, 60_000);

const ArtifactId = z.string().uuid();

/**
 * The chat the person opened the artifact from: the bubble's space (`nearby`, named as the bots name it) or the
 * Matrix room of a direct chat (`dm`). Only a bubble can be checked here, and only a bubble needs it: in a direct
 * chat the person is the one who asked for the artifact, and its owner may open it from anywhere.
 */
const Chat = z.object({ kind: z.enum(["nearby", "dm"]), ref: z.string().min(1).max(255) });

const OpenBody = z.object({
    chat: Chat.optional(),
    intent: z.enum(["window", "lookup"]).optional().catch(undefined),
    version: z.number().int().min(1).optional(),
});
const ViewerBody = z.object({ chat: Chat.optional() });
const PictureBody = ViewerBody.extend({ locale: z.enum(["ar", "en"]).optional() });
const PictureEditBody = PictureBody.extend(pictureChange)
    .strict()
    .refine(
        (input) =>
            (input.choice !== undefined || input.line !== undefined) &&
            (input.image === undefined || input.choice === "own")
    );
const InChatBody = z.object({
    chat: Chat,
    offset: z.number().int().min(0).max(1_000_000).optional(),
    /** The bot of a direct chat: its list also holds what that bot made for this person in other chats. */
    botId: z.string().min(1).max(255).optional(),
});
const OwnedBody = z.object({ offset: z.number().int().min(0).max(1_000_000).optional() });
const RestoreBody = z.object({ chat: Chat.optional(), number: z.number().int().min(1) });
const PayBody = z
    .object({
        chat: Chat.optional(),
        start: z.boolean().optional(),
        order: z.string().min(1).max(100).optional(),
        /** The window's own id for one purchase wish (never the page's): the same one again finds the order it made. */
        intentId: z
            .string()
            .regex(/^[A-Za-z0-9_-]{8,64}$/)
            .optional(),
        /** Check payment: where the order made for `intentId` stands. */
        check: z.boolean().optional(),
        /** Restore purchase: this buyer's verified paid order for the page's offer. */
        restore: z.boolean().optional(),
        /** What a guest's window keeps for them (Orbit stores only its hash), and the code of a receipt link they opened. Orbit checks their form. */
        recoveryCode: z.string().max(200).optional(),
        receiptCode: z.string().max(200).optional(),
        /** With a start: the version the window has open. Orbit never charges terms set on a newer version on it. */
        shownVersion: z.number().int().min(1).max(1_000_000).optional(),
    })
    .strict();
/**
 * One thing at a time: a checkout, a look at an order, a check of a wish, or a restore. A check is about one wish, and a wish
 * only goes with a start or a check. Null for anything else.
 */
export function parsePayBody(
    raw: unknown
): { chat: z.infer<typeof Chat> | undefined; request: ArtifactPayRequest } | null {
    const body = PayBody.safeParse(raw);
    if (!body.success) return null;
    const { chat, ...request } = body.data;
    if ([request.start, request.order, request.check, request.restore].filter(Boolean).length > 1) return null;
    if (request.check && !request.intentId) return null;
    if (request.intentId && !request.start && !request.check) return null;
    // The version on screen goes only with a start (it is what the start is checked against)
    if (request.shownVersion !== undefined && !request.start) return null;
    return { chat, request };
}
/** A page's AI job (item 45): one thing at a time. Orbit checks the values against the job itself. */
const AiBody = z
    .object({
        chat: Chat.optional(),
        inputs: z.record(z.string().max(40), z.union([z.string().max(4_000), z.number()])).optional(),
        approve: z
            .object({
                hash: z.string().length(64),
                runsOn: z.string().min(1).max(100),
                usesPerDay: z.number().int().min(1),
                usesPerVisitor: z.number().int().min(1),
                triesPerVisitor: z.number().int().min(1),
                answerTokens: z.number().int().min(256).max(1_000_000).nullable().optional(),
            })
            .strict()
            .optional(),
        stop: z.boolean().optional(),
        toldMakersServer: z.boolean().optional(),
    })
    .strict()
    .refine((body) => [body.inputs, body.approve, body.stop].filter(Boolean).length <= 1);
const UnpublishBody = z.object({ chat: Chat.optional() }).strict();
const PublishBody = z
    .object({
        chat: Chat.optional(),
        version: z.number().int().min(1).optional(),
        // Orbit judges the zone. It goes on in a header, so anything that is not shaped like a zone is left out, never a reason to refuse
        timeZone: z
            .string()
            .regex(/^[A-Za-z0-9_+/-]{1,100}$/)
            .optional()
            .catch(undefined),
    })
    .strict();
const ShareBody = z
    .object({
        chat: Chat.optional(),
        openScope: z.enum(OPEN_SCOPES).optional(),
        changeScope: z.enum(CHANGE_SCOPES).optional(),
    })
    .refine((body) => body.openScope !== undefined || body.changeScope !== undefined);

/** Who is looking and whether they are in the chat, as the pusher knows it (never as the browser claims it). */
export function viewerOf(
    userIdentifier: string,
    isLogged: boolean,
    chat: z.infer<typeof Chat> | undefined,
    isUserInSpace: (userIdentifier: string, spaceName: string) => boolean = (user, space) =>
        socketManager.isUserInSpace(user, space)
): ArtifactViewer {
    return {
        person: { signedIn: isLogged, identifier: userIdentifier },
        inChat: chat?.kind === "nearby" && isBubbleSpaceName(chat.ref) && isUserInSpace(userIdentifier, chat.ref),
        // Orbit counts inChat only when this is the chat the artifact was made in
        ...(chat ? { chat } : {}),
    };
}

/** The person's Do Not Track and Global Privacy Control, passed on to Orbit where it measures. */
function optOuts(req: Request): { dnt: boolean; gpc: boolean } {
    return { dnt: req.get("dnt")?.trim() === "1", gpc: req.get("sec-gpc")?.trim() === "1" };
}

function sendError(res: Response, error: unknown, what: string): void {
    if (error instanceof ArtifactsError) {
        res.status(error.status).json({ error: error.code, ...(error.unsure ? { unsure: true } : {}) });
        return;
    }
    // Never the artifact or the person: only that it broke
    console.error(`Could not ${what} an artifact:`, error instanceof Error ? error.message : "unknown error");
    res.status(502).json({ error: "artifacts_unavailable" });
}

/**
 * The browser's way to the live artifacts of the game (game #1422): opening one, its versions and its code. Orbit
 * holds the artifacts and decides who may see what; the pusher tells Orbit who is asking and whether they are in the
 * chat the artifact was made in.
 */
export class ArtifactController extends BaseHttpController {
    routes(): void {
        for (const [action, route] of Object.entries(browseRoutes)) {
            const path = `/artifacts/discover/${action}`;
            this.app.options(path, (_req, res) => res.status(200).send(""));
            this.app.post(path, [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(
                    req,
                    res,
                    "browse",
                    async (viewer) => {
                        const who = viewer(undefined);
                        if (!route.guest && !who.person.signedIn) throw new ArtifactsError("unauthorized", 401);
                        const body = route.body.safeParse(req.body ?? {});
                        if (!body.success) throw new ArtifactsError("invalid_request", 400);
                        return artifactsService.discoverRequest(
                            `/api/discover/${action}`,
                            body.data,
                            who,
                            route.answer,
                            action === "measure" || action === "star" ? optOuts(req) : undefined
                        );
                    },
                    true,
                    true,
                    action === "measure" ? impressionLimiter : artifactRateLimiter
                );
            });
        }
        for (const [action, route] of Object.entries(libraryRoutes)) {
            const path = `/artifacts/library/${action}`;
            this.app.options(path, (_req, res) => res.status(200).send(""));
            this.app.post(path, [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(
                    req,
                    res,
                    "open",
                    async (viewer) => {
                        // A team Library is for signed-in members: a guest is turned away here, and Orbit decides the rest
                        const { person } = viewer(undefined);
                        if (!person.signedIn) throw new ArtifactsError("unauthorized", 401);
                        const body = route.body.safeParse(req.body ?? {});
                        if (!body.success) throw new ArtifactsError("invalid_request", 400);
                        const { timeZone } = body.data as { timeZone?: string };
                        return artifactsService.libraryRequest(
                            route.path(body.data),
                            route.send(body.data),
                            person,
                            route.answer,
                            timeZone
                        );
                    },
                    true,
                    true,
                    action === "picture" ? pictureRateLimiter : artifactRateLimiter
                );
            });
        }
        for (const [action, route] of Object.entries(memberRoutes)) {
            const path = `/artifacts/:id/${action}`;
            this.app.options(path, (_req, res) => res.status(200).send(""));
            this.app.post(path, [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(
                    req,
                    res,
                    "share",
                    async (viewer, id) => {
                        const who = viewer(undefined);
                        if (!who.person.signedIn) throw new ArtifactsError("unauthorized", 401);
                        const body = route.body.safeParse(req.body ?? {});
                        if (!body.success) throw new ArtifactsError("invalid_request", 400);
                        return artifactsService.discoverRequest(
                            `/api/artifacts/${id}/${action}`,
                            body.data,
                            who,
                            route.answer,
                            // Orbit counts a copy as an event, so it hears the person's opt-out too
                            action === "copy" ? optOuts(req) : undefined
                        );
                    },
                    false,
                    true
                );
            });
        }

        /**
         * @openapi
         * /artifacts/{id}/open:
         *   post:
         *     description: Opens a live artifact for the signed token's person. Answers with the artifact, the version to
         *       show (the latest unless one is asked for), the address its file is served from, and what the person may do.
         *       The address of a "Just you" artifact is for this one opening, and `urlLifeMs` says how long it goes on working.
         *     responses:
         *       200:
         *         description: The artifact and what the person may do with it
         *       404:
         *         description: No such artifact, or the person may not open it ("kept_private" when its owner keeps it
         *           to themselves and the person is in the chat it was made in)
         *       429:
         *         description: Too many requests; try again in a minute
         */
        this.app.options("/artifacts/in-chat", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/owned", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/open", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/render", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/versions", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/versions/:number", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/versions/:number/picture", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/restore", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/share", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/publish", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/unpublish", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/pay", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/artifacts/:id/ai", (req: Request, res: Response) => {
            res.status(200).send("");
        });

        /**
         * @openapi
         * /artifacts/in-chat:
         *   post:
         *     description: The artifacts made in one chat that the signed token's person may open, newest change first,
         *       50 at a time (the chat's Artifacts group and list). Answers { artifacts, total, next }.
         *     responses:
         *       200:
         *         description: One page of the chat's artifacts
         *       400:
         *         description: No chat named, or a bad offset
         *       429:
         *         description: Too many requests; try again in a minute
         */
        this.app.post("/artifacts/in-chat", [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
            await this.answer(
                req,
                res,
                "list",
                async (viewer) => {
                    const body = InChatBody.safeParse(req.body ?? {});
                    if (!body.success) throw new ArtifactsError("invalid_request", 400);
                    return artifactsService.listInChat(viewer(body.data.chat), body.data.offset ?? 0, body.data.botId);
                },
                true
            );
        });

        /**
         * @openapi
         * /artifacts/owned:
         *   post:
         *     description: Every artifact the signed token's person owns, from every chat and bot, newest change first,
         *       50 at a time (Your artifacts in the window). Answers { artifacts, total, next }; a guest gets none.
         *     responses:
         *       200:
         *         description: One page of the person's artifacts
         *       400:
         *         description: A bad offset
         *       429:
         *         description: Too many requests; try again in a minute
         */
        this.app.post("/artifacts/owned", [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
            await this.answer(
                req,
                res,
                "list",
                async (viewer) => {
                    const body = OwnedBody.safeParse(req.body ?? {});
                    if (!body.success) throw new ArtifactsError("invalid_request", 400);
                    return artifactsService.listOwned(viewer(undefined).person, body.data.offset ?? 0);
                },
                true
            );
        });

        this.app.post("/artifacts/:id/open", [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
            await this.answer(req, res, "open", async (viewer, id, measure) => {
                const body = OpenBody.safeParse(req.body ?? {});
                if (!body.success) throw new ArtifactsError("invalid_request", 400);
                const { chat, version, intent } = body.data;
                return artifactsService.open(id, viewer(chat), version, intent, measure);
            });
        });

        // Same empty answer for a missing, expired or already used receipt. This route has no bearing on the UI.
        this.app.post(
            "/artifacts/:id/render",
            [authenticated],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                const user = res.userIdentifier;
                const id = ArtifactId.safeParse(req.params.id);
                const body = RenderBody.safeParse(req.body);
                if (user && id.success && body.success && renderRateLimiter.take(user)) {
                    const viewer = viewerOf(user, res.isLogged ?? false, undefined);
                    await artifactsService
                        .render(id.data, body.data.renderToken, viewer, mayMeasure(req.headers))
                        .catch(() => undefined);
                }
                res.setHeader("Cache-Control", "no-store");
                res.status(204).end();
            }
        );

        this.app.post(
            "/artifacts/:id/versions",
            [authenticated],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(req, res, "list the versions of", async (viewer, id) => {
                    const body = ViewerBody.safeParse(req.body ?? {});
                    if (!body.success) throw new ArtifactsError("invalid_request", 400);
                    return { versions: await artifactsService.listVersions(id, viewer(body.data.chat)) };
                });
            }
        );

        this.app.post(
            "/artifacts/:id/versions/:number",
            [authenticated],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(req, res, "read the code of", async (viewer, id) => {
                    const number = z.coerce.number().int().min(1).safeParse(req.params.number);
                    const body = ViewerBody.safeParse(req.body ?? {});
                    if (!number.success || !body.success) throw new ArtifactsError("invalid_request", 400);
                    return artifactsService.readCode(id, number.data, viewer(body.data.chat));
                });
            }
        );

        this.app.post(
            "/artifacts/:id/versions/:number/picture",
            [authenticated],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(
                    req,
                    res,
                    "picture",
                    async (viewer, id) => {
                        const number = z.coerce.number().int().min(1).safeParse(req.params.number);
                        const body = PictureBody.safeParse(req.body ?? {});
                        if (!number.success || !body.success) throw new ArtifactsError("invalid_request", 400);
                        return artifactsService.readPicture(id, number.data, viewer(body.data.chat), body.data.locale);
                    },
                    false,
                    true,
                    pictureRateLimiter
                );
            }
        );

        // Parse up to a 10 MiB file in a data URL only here and after sign-in. Keep the normal JSON limit elsewhere.
        const editPath = "/artifacts/:id/versions/:number/picture/edit";
        this.app.options(editPath, (_req, res) => res.status(200).send(""));
        this.app.post(
            editPath,
            [authenticated, json({ type: PICTURE_EDIT_TYPE, limit: "14mb" })],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(
                    req,
                    res,
                    "edit picture",
                    async (viewer, id) => {
                        const number = z.coerce.number().int().positive().safeParse(req.params.number);
                        const body = PictureEditBody.safeParse(req.body);
                        if (!number.success || !body.success) throw new ArtifactsError("invalid_request", 400);
                        const { chat, ...edit } = body.data;
                        return artifactsService.editPicture(id, number.data, viewer(chat), edit);
                    },
                    false,
                    true
                );
            }
        );

        /**
         * @openapi
         * /artifacts/{id}/restore:
         *   post:
         *     description: The owner makes an older version the latest again. Orbit saves it as a new version, so no
         *       version is lost. Answers like open, with the new latest version.
         *     responses:
         *       200:
         *         description: The artifact with its new latest version
         *       403:
         *         description: The person may open it but is not its owner
         *       404:
         *         description: No such artifact, or the person may not open it
         *       409:
         *         description: That version is already the latest, or the artifact has as many versions as it may keep
         */
        this.app.post(
            "/artifacts/:id/restore",
            [authenticated],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(req, res, "restore a version of", async (viewer, id, measure) => {
                    const body = RestoreBody.safeParse(req.body ?? {});
                    if (!body.success) throw new ArtifactsError("invalid_request", 400);
                    return artifactsService.restore(id, body.data.number, viewer(body.data.chat), measure);
                });
            }
        );

        /**
         * @openapi
         * /artifacts/{id}/share:
         *   post:
         *     description: The owner says who can open it ("me", "chat", "link" or "public") and who can ask for changes ("owner"
         *       or "openers"), one or both. Answers with the artifact as it now is.
         *     responses:
         *       200:
         *         description: The artifact with its new sharing
         *       400:
         *         description: Neither was sent, or one is not a known choice
         *       403:
         *         description: The person may open it but is not its owner
         *       404:
         *         description: No such artifact, or the person may not open it
         *       503:
         *         description: '"me" was asked for and Orbit cannot keep files private as it is set up
         *           ("private_files_not_configured"); nothing changed'
         */
        this.app.post(
            "/artifacts/:id/share",
            [authenticated],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(req, res, "share", async (viewer, id, measure) => {
                    const body = ShareBody.safeParse(req.body ?? {});
                    if (!body.success) throw new ArtifactsError("invalid_request", 400);
                    const { chat, ...sharing } = body.data;
                    return artifactsService.share(id, sharing, viewer(chat), measure);
                });
            }
        );

        /**
         * @openapi
         * /artifacts/{id}/publish:
         *   post:
         *     description: The owner publishes a version of an artifact shared by link or Public (game #2115): people who open
         *       it only by its link see that version, under the title it has now, until the owner publishes another. The
         *       body names the version the owner was looking at; the latest when it does not. Answers { artifact }.
         *     responses:
         *       200:
         *         description: The artifact as it now is, with `published`
         *       403:
         *         description: The person may open it but is not its owner
         *       404:
         *         description: No such artifact or version, or the person may not open it
         *       409:
         *         description: It is not shared by link or Public ("not_shared")
         *       429:
         *         description: Too many requests; try again in a minute
         */
        this.app.post(
            "/artifacts/:id/publish",
            [authenticated],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(req, res, "publish", async (viewer, id, measure) => {
                    const body = PublishBody.safeParse(req.body ?? {});
                    if (!body.success) throw new ArtifactsError("invalid_request", 400);
                    const { chat, version, timeZone } = body.data;
                    return artifactsService.publish(id, version, viewer(chat), measure, timeZone);
                });
            }
        );

        /**
         * @openapi
         * /artifacts/{id}/unpublish:
         *   post:
         *     description: The owner takes an artifact shared by link back from everyone who has the link (Publish round 2):
         *       from the next look a visitor is told it is not there, one who has it open too. The owner and the people in its
         *       chat still open it, and it can be published again. Answers { artifact }.
         *     responses:
         *       200:
         *         description: The artifact as it now is, with no `published`
         *       403:
         *         description: The person may open it but is not its owner
         *       404:
         *         description: No such artifact, or the person may not open it
         *       409:
         *         description: It is not shared by link or Public ("not_shared")
         *       429:
         *         description: Too many requests; try again in a minute
         */
        this.app.post(
            "/artifacts/:id/unpublish",
            [authenticated],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(req, res, "unpublish", async (viewer, id, measure) => {
                    const body = UnpublishBody.safeParse(req.body ?? {});
                    if (!body.success) throw new ArtifactsError("invalid_request", 400);
                    return artifactsService.unpublish(id, viewer(body.data.chat), measure);
                });
            }
        );

        /**
         * @openapi
         * /artifacts/{id}/pay:
         *   post:
         *     description: The payment side of a page that takes payments (game #2044). With neither `start` nor `order`,
         *       answers { enabled }. `start: true` starts a checkout for the amount its owner set (the body holds no amount)
         *       and answers { orderId, checkoutUrl, app }; with the window's own `intentId` a start sent again finds the order
         *       it made. `order` answers where that order stands { status, checkoutUrl, testPayment, pollAfterMs }. `check`
         *       (with `intentId`) answers the same for the order that wish made, and `restore` answers { status: paid | checking
         *       | none } for this buyer's purchase. A guest's window sends its `recoveryCode`. Whoever may open the artifact may pay on it.
         *     responses:
         *       200:
         *         description: What was asked
         *       404:
         *         description: No such artifact, or the person may not open it
         *       409:
         *         description: Payments are unavailable on this page ("unavailable")
         *       429:
         *         description: Too many tries ("limit"), or too many requests
         */
        this.app.post("/artifacts/:id/pay", [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
            await this.answer(req, res, "pay on", async (viewer, id) => {
                const parsed = parsePayBody(req.body ?? {});
                if (!parsed) throw new ArtifactsError("invalid_request", 400);
                const { chat, request } = parsed;
                return artifactsService.pay(id, request, viewer(chat));
            });
        });

        /**
         * @openapi
         * /artifacts/{id}/ai:
         *   post:
         *     description: A page with one AI job. With nothing more, where it stands (and, for its owner, the job and their
         *       settings); with `inputs`, one use of it; `approve` and `stop` are its owner's alone.
         *     responses:
         *       200:
         *         description: Where the job stands, or how the use ended
         *       403:
         *         description: Only its owner can change it
         *       404:
         *         description: No such artifact, or the person may not open it
         *       409:
         *         description: The job changed since it was shown, or the chosen key is gone
         *       429:
         *         description: Too many requests; try again in a minute
         */
        this.app.post("/artifacts/:id/ai", [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
            await this.answer(req, res, "use the AI of", async (viewer, id) => {
                const body = AiBody.safeParse(req.body ?? {});
                if (!body.success) throw new ArtifactsError("invalid_request", 400);
                const { chat, ...request } = body.data;
                // The address is only for counting a guest's uses (Orbit keeps a keyed hash of it, never the address)
                return artifactsService.ai(id, request, viewer(chat), proxySeenAddress(req));
            });
        });

        for (const endpoint of ["collections", "makers"] as const) {
            const path = `/artifacts/${endpoint}`;
            this.app.options(path, (_req: Request, res: Response) => res.status(200).send(""));
            this.app.post(path, [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
                await this.answer(
                    req,
                    res,
                    "open",
                    async (viewer) => {
                        const request = galleryRequest(endpoint, req.body, res.isLogged ?? false);
                        if (!request) throw new ArtifactsError("invalid_request", 400);
                        return artifactsService.discoverRequest(
                            `/api/${endpoint}`,
                            request.body,
                            viewer(request.chat),
                            request.output,
                            undefined,
                            ["not_listed", "changed", "full", "too_many"]
                        );
                    },
                    true,
                    true
                );
            });
        }
    }

    private async answer(
        req: Request,
        res: ResponseWithUserIdentifier,
        what: string,
        handle: (
            viewer: (chat: z.infer<typeof Chat> | undefined) => ArtifactViewer,
            id: string,
            /** Whether this browser may be counted (see mayMeasure) */
            measure: boolean
        ) => Promise<unknown>,
        noId = false,
        privateRequest = false,
        limiter = artifactRateLimiter
    ): Promise<void> {
        if (privateRequest) res.setHeader("Cache-Control", "private, no-store");
        else debug(`ArtifactController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
        const id = noId ? { success: true as const, data: "" } : ArtifactId.safeParse(req.params.id);
        if (!id.success) {
            res.status(404).json({ error: "not_found" });
            return;
        }
        const user = res.userIdentifier;
        if (!user) {
            res.status(401).json({ error: "unauthorized" });
            return;
        }
        if (!limiter.take(user)) {
            res.status(429).json({ error: "too_many_requests" });
            return;
        }
        try {
            const answer = await handle(
                (chat) => viewerOf(user, res.isLogged ?? false, chat),
                id.data,
                mayMeasure(req.headers)
            );
            if (!privateRequest) res.setHeader("Cache-Control", "no-store");
            res.status(200).json(answer);
        } catch (error) {
            if (privateRequest && !(error instanceof ArtifactsError)) res.status(502).json({ error: "unavailable" });
            else sendError(res, error, what);
        }
    }
}
