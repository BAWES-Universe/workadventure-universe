import { randomUUID } from "node:crypto";
import type { ServerUnaryCall } from "@grpc/grpc-js";
import * as Sentry from "@sentry/node";
import type { Express, Request, Response } from "express";
import multer from "multer";
import { z } from "zod";
import type { EditMapCommandMessage, EditMapCommandWithKeyMessage } from "@workadventure/messages";
import { GRPC_MAX_MESSAGE_SIZE } from "../Enum/EnvironmentVariable";
import { mapsManager } from "../MapsManager";
import { extractUniverseWorldPath, mapStorageServer, wamUrlInWorld } from "../MapStorageServer";
import { passportAuthenticator } from "../Services/Authentication";
import { CustomEntityCollectionService } from "../Services/CustomEntityCollectionService";
import { listWorldMapKeys } from "../Services/CustomEntityCopies";
import { mapPathUsingDomainWithPrefix } from "../Services/PathMapper";
import { uploadDeletionNotifier } from "../Services/UploadDeletionNotifier";
import { listWorldUploads, refusalOf } from "../Services/WorldUploads";
import type { UploadsUser } from "../Services/WorldUploads";

const Caller = z.object({
    // The address of any map of the world, as rooms are known by
    mapUrl: z
        .string()
        .url()
        .refine((url) => url.endsWith(".wam"), "Not a map address"),
    user: z.object({
        uuid: z.string().min(1),
        name: z.string().default(""),
        tags: z.array(z.string()).default([]),
        canEdit: z.boolean(),
    }),
});

const Change = Caller.extend({
    change: z.discriminatedUnion("type", [
        z.object({ type: z.literal("delete"), id: z.string().min(1) }),
        z.object({
            type: z.literal("modify"),
            id: z.string().min(1),
            name: z.string().trim().min(1).max(200),
            tags: z.array(z.string().trim().min(1).max(100)).max(50),
            depthOffset: z.number().int(),
            collisionGrid: z
                .array(z.array(z.number().int().min(0).max(1)).max(100))
                .max(100)
                .optional(),
        }),
        z.object({ type: z.literal("replace"), id: z.string().min(1), fileName: z.string().min(1).max(200) }),
    ]),
});

type Change = z.infer<typeof Change>;

const picture = multer({ storage: multer.memoryStorage(), limits: { fileSize: GRPC_MAX_MESSAGE_SIZE, files: 1 } });

function worldOf(mapUrl: string) {
    const url = new URL(mapUrl);
    return {
        url,
        mapKey: mapPathUsingDomainWithPrefix(url.pathname, url.hostname),
        universeWorldPath: extractUniverseWorldPath(url.pathname),
    };
}

/** The edit, run as if this person had made it in a room, so it follows exactly the rules of the map editor. */
function run(
    mapUrl: string,
    user: UploadsUser,
    message: NonNullable<EditMapCommandMessage["editMapMessage"]>["message"]
): Promise<EditMapCommandMessage> {
    const request: EditMapCommandWithKeyMessage = {
        mapKey: mapUrl,
        editMapCommandMessage: { id: randomUUID(), editMapMessage: { message } },
        connectedUserTags: user.tags,
        userCanEdit: user.canEdit,
        userUUID: user.uuid,
        userName: user.name,
    };
    return new Promise((resolve, reject) => {
        mapStorageServer.handleEditMapCommandWithKeyMessage(
            { request } as ServerUnaryCall<EditMapCommandWithKeyMessage, EditMapCommandMessage>,
            (error, answer) => (answer ? resolve(answer) : reject(new Error(`No answer: ${JSON.stringify(error)}`)))
        );
    });
}

/**
 * Makes one change to an upload from outside the game. The people in the rooms are told as for a change made there:
 * the editor tells the rooms it did not come from, so the one named here, and for a rename every room, is told too.
 *
 * @returns The reason it was refused, or undefined when it was done.
 */
export async function changeUpload({ mapUrl, user, change }: Change, file?: Uint8Array): Promise<string | undefined> {
    const { url, mapKey, universeWorldPath } = worldOf(mapUrl);
    let answers: EditMapCommandMessage[];

    if (change.type === "delete") {
        answers = [
            await run(mapUrl, user, {
                $case: "deleteCustomEntityMessage",
                deleteCustomEntityMessage: { id: change.id, wholeUpload: true, pictureIds: [] },
            }),
        ];
    } else if (change.type === "replace") {
        if (!file) return "There is no picture";
        answers = [
            await run(mapUrl, user, {
                $case: "replaceCustomEntityPictureMessage",
                replaceCustomEntityPictureMessage: {
                    id: change.id,
                    file,
                    imagePath: `${randomUUID()}-${change.fileName}`,
                },
            }),
        ];
    } else {
        const uploads = new CustomEntityCollectionService(url.hostname, universeWorldPath);
        const pictures = await uploads.getUploadPictures(change.id);
        if (pictures.length === 0) return "There is no such upload";
        answers = [];
        // Name, category, blocking and depth belong to the whole upload, so every picture of it gets them
        for (const { id } of pictures) {
            answers.push(
                // eslint-disable-next-line no-await-in-loop
                await run(mapUrl, user, {
                    $case: "modifyCustomEntityMessage",
                    modifyCustomEntityMessage: {
                        id,
                        name: change.name,
                        tags: change.tags,
                        depthOffset: change.depthOffset,
                        collisionGrid: change.collisionGrid,
                    },
                })
            );
        }
    }

    const refused = answers.map(refusalOf).find((reason) => reason !== undefined);
    if (refused !== undefined) return refused;

    const rooms = [mapUrl];
    if (change.type === "modify") {
        const { mapKeys } = await listWorldMapKeys(mapKey, universeWorldPath);
        for (const [key, pathInWorld] of mapKeys) {
            if (key !== mapKey) rooms.push(wamUrlInWorld(url, universeWorldPath, pathInWorld));
        }
    }
    for (const answer of answers) {
        uploadDeletionNotifier.tell(rooms, answer).catch((error: unknown) => {
            console.error(`[${new Date().toISOString()}]`, error);
            Sentry.captureException(error);
        });
    }
    return undefined;
}

/**
 * A world's uploads for tools outside the game, such as the admin site. The caller holds the map storage token and
 * says who is asking; what that person may see and change is decided here, by the map editor's own rules.
 */
export class UploadsController {
    constructor(app: Express) {
        app.post("/uploads/list", passportAuthenticator, (req: Request, res: Response) => {
            this.list(req, res).catch((error: unknown) => this.fail(error, res));
        });
        app.post("/uploads/change", passportAuthenticator, picture.single("file"), (req: Request, res: Response) => {
            this.change(req, res).catch((error: unknown) => this.fail(error, res));
        });
    }

    private async list(req: Request, res: Response): Promise<void> {
        const asked = Caller.safeParse(req.body);
        if (!asked.success) {
            res.status(400).json({ error: "Invalid request" });
            return;
        }
        const { url, mapKey, universeWorldPath } = worldOf(asked.data.mapUrl);
        const uploads = await listWorldUploads(
            {
                mapKey,
                universeWorldPath,
                hostname: url.hostname,
                loadGameMap: (key) => mapsManager.readGameMap(key),
            },
            asked.data.user
        );
        res.json({ uploads });
    }

    private async change(req: Request, res: Response): Promise<void> {
        let body: unknown;
        try {
            body = JSON.parse((req.body as { request?: string }).request ?? "");
        } catch {
            body = undefined;
        }
        const asked = Change.safeParse(body);
        if (!asked.success) {
            res.status(400).json({ error: "Invalid request" });
            return;
        }
        const refused = await changeUpload(asked.data, req.file ? new Uint8Array(req.file.buffer) : undefined);
        if (refused !== undefined) {
            res.status(refused.includes("is not allowed") ? 403 : 409).json({ error: refused });
            return;
        }
        res.json({ done: true });
    }

    private fail(error: unknown, res: Response): void {
        console.error(`[${new Date().toISOString()}]`, error);
        Sentry.captureException(error);
        res.status(500).json({ error: "Something went wrong" });
    }
}
