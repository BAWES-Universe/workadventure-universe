import * as Sentry from "@sentry/node";
import type { Request, Response } from "express";
import { z } from "zod";
import { MATRIX_DOMAIN } from "../enums/EnvironmentVariable";
import { authenticated } from "../middlewares/Authenticated";
import { removeOwnChatFile } from "../services/ChatFileRemoval";
import { chatIdVerifier, describeChatIdError } from "../services/ChatIdVerifier";
import { matrixProvider } from "../services/MatrixProvider";
import { BaseHttpController } from "./BaseHttpController";

const RemoveBody = z.object({ matrixAccessToken: z.string().min(1), file: z.string().min(1) });

export class ChatFileController extends BaseHttpController {
    routes(): void {
        /**
         * @openapi
         * /chat/file/remove:
         *   post:
         *     description: Removes a file the person themselves uploaded to the chat server, so its address no longer opens it.
         *     responses:
         *       200:
         *         description: The file is gone
         *       400:
         *         description: No chat sign-in or no file named
         *       403:
         *         description: The chat sign-in is not accepted, or the file is not theirs
         *       502:
         *         description: The chat server could not do it
         */
        this.app.post("/chat/file/remove", [authenticated], async (req: Request, res: Response) => {
            const body = RemoveBody.safeParse(req.body ?? {});
            if (!body.success) {
                res.status(400).json({ error: "invalid_request" });
                return;
            }
            try {
                const result = await removeOwnChatFile(
                    {
                        whoIs: (token) => chatIdVerifier.getMatrixUserIdForAccessToken(token),
                        call: (method, path) => matrixProvider.call(method, path),
                        domain: MATRIX_DOMAIN,
                    },
                    body.data.matrixAccessToken,
                    body.data.file
                );
                if (result !== "removed") {
                    res.status(403).json({ error: result });
                    return;
                }
                res.json({});
            } catch (e) {
                // The error of a failed call carries the request, sign-in included: only what failed is kept
                const safeError = describeChatIdError(e);
                console.error("Could not remove a chat file", safeError.message);
                Sentry.captureException(safeError);
                res.status(502).json({ error: "failed" });
            }
        });
    }
}
