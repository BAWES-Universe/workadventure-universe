import express from "express";
import type { Request, Response } from "express";
import { z } from "zod";
import { MAX_EMOJI_UPLOAD_BYTES } from "../../common/CustomEmoji";
import type { ResponseWithUserIdentifier } from "../middlewares/Authenticated";
import { authenticated } from "../middlewares/Authenticated";
import { EmojiError, emojiService } from "../services/EmojiService";
import type { EmojiPerson } from "../services/EmojiService";
import { PerUserRateLimiter } from "../services/LinkPreviewService";
import { socketManager } from "../services/SocketManager";
import { BaseHttpController } from "./BaseHttpController";

const askLimiter = new PerUserRateLimiter(120, 60_000);
const addLimiter = new PerUserRateLimiter(20, 60_000);

const RoomUrl = z.string().url().max(2000);
const ListBody = z.object({ roomUrl: RoomUrl });
const AddQuery = z.object({ roomUrl: RoomUrl, name: z.string().min(1).max(100) });
const FileQuery = z.object({ roomUrl: RoomUrl });
const EmojiId = z.string().uuid();

/**
 * The browser's way to its universe's emojis. Orbit keeps them and decides who may add; the pusher says who is asking,
 * and only answers about the room they are in.
 */
export class EmojiController extends BaseHttpController {
    routes(): void {
        this.app.options("/emojis/list", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/emojis/add", (req: Request, res: Response) => {
            res.status(200).send("");
        });
        this.app.options("/emojis/:id/file", (req: Request, res: Response) => {
            res.status(200).send("");
        });

        /**
         * @openapi
         * /emojis/list:
         *   post:
         *     description: The emojis of the universe of the room the signed token's person is in, and whether they may
         *       add one.
         *     responses:
         *       200:
         *         description: The universe and its emojis
         */
        this.app.post("/emojis/list", [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
            const body = ListBody.safeParse(req.body ?? {});
            await this.answer(
                res,
                askLimiter,
                body.success ? body.data.roomUrl : undefined,
                async (roomUrl, person) => {
                    res.json(await emojiService.list(roomUrl, person));
                }
            );
        });

        /**
         * @openapi
         * /emojis/add:
         *   post:
         *     description: Adds an emoji to the universe of the room. The body is the picture's own bytes; `roomUrl` and
         *       `name` are in the query.
         *     responses:
         *       201:
         *         description: Added
         *       409:
         *         description: The name is taken, or the universe is full
         */
        this.app.post(
            "/emojis/add",
            [authenticated, express.raw({ type: () => true, limit: MAX_EMOJI_UPLOAD_BYTES })],
            async (req: Request, res: ResponseWithUserIdentifier) => {
                const query = AddQuery.safeParse(req.query);
                await this.answer(
                    res,
                    addLimiter,
                    query.success ? query.data.roomUrl : undefined,
                    async (roomUrl, person) => {
                        const picture: unknown = req.body;
                        if (!Buffer.isBuffer(picture) || picture.length === 0 || !query.success) {
                            throw new EmojiError("not_a_picture", 400);
                        }
                        await emojiService.add(roomUrl, person, query.data.name, picture);
                        res.status(201).json({ ok: true });
                    }
                );
            }
        );

        /**
         * @openapi
         * /emojis/{id}/file:
         *   get:
         *     description: One emoji's picture, to be copied into a private chat.
         *     responses:
         *       200:
         *         description: The picture
         */
        this.app.get("/emojis/:id/file", [authenticated], async (req: Request, res: ResponseWithUserIdentifier) => {
            const query = FileQuery.safeParse(req.query);
            const id = EmojiId.safeParse(req.params.id);
            await this.answer(
                res,
                askLimiter,
                query.success && id.success ? query.data.roomUrl : undefined,
                async (roomUrl, person) => {
                    const picture = await emojiService.picture(roomUrl, person, req.params.id);
                    res.type("image/webp").send(picture);
                }
            );
        });
    }

    private async answer(
        res: ResponseWithUserIdentifier,
        limiter: PerUserRateLimiter,
        roomUrl: string | undefined,
        ask: (roomUrl: string, person: EmojiPerson) => Promise<void>
    ): Promise<void> {
        const identifier = res.userIdentifier;
        if (!identifier || !roomUrl) {
            res.status(400).json({ error: "invalid_request" });
            return;
        }
        if (!limiter.take(identifier)) {
            res.status(429).json({ error: "too_many" });
            return;
        }
        // The universe is the one of a room the person is in right now, never just one the browser names
        const room = socketManager.roomOf(identifier, roomUrl);
        if (!room) {
            res.status(403).json({ error: "not_in_room" });
            return;
        }
        try {
            await ask(room, { signedIn: !!res.isLogged, identifier });
        } catch (error) {
            if (error instanceof EmojiError) {
                res.status(error.status).json({ error: error.code });
                return;
            }
            console.error("Could not answer about emojis:", error instanceof Error ? error.message : "unknown error");
            res.status(502).json({ error: "emojis_unavailable" });
        }
    }
}
