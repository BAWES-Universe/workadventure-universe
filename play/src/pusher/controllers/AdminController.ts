import { pipeline } from "stream";
import { Metadata } from "@grpc/grpc-js";
import type { Application, Request, Response } from "express";
import type { RoomDescription, RoomsList } from "@workadventure/messages";
import { z } from "zod";
import axios from "axios";
import Debug from "debug";
import { apiClientRepository } from "../services/ApiClientRepository";
import { socketManager } from "../services/SocketManager";
import { adminToken } from "../middlewares/AdminToken";
import { validatePostQuery } from "../services/QueryValidator";
import { toRoomDetails } from "../services/RoomDetails";
import {
    ChatAccountJobs,
    chatJobRecords,
    ChatAccounts,
    NotTheirChatAccount,
    storedFileLink,
} from "../services/ChatAccounts";
import { matrixProvider } from "../services/MatrixProvider";
import { FRONT_URL, MATRIX_API_URI, MATRIX_DOMAIN, PUSHER_URL, UPLOADER_URL } from "../enums/EnvironmentVariable";
import { BaseHttpController } from "./BaseHttpController";

const debug = Debug("pusher:requests");

/** Who a chat account request is about, as Orbit knows them. */
const chatPersonSchema = z.object({
    subject: z.string().min(1),
    provider: z.string().min(1).optional(),
    email: z.string().nullish(),
    chatId: z.string().nullish(),
    createdBefore: z.number().optional(),
});

const chatFileSchema = chatPersonSchema.extend({
    id: z.string().min(1).optional(),
    stored: z
        .object({
            bucket: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/),
            fileId: z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(\.[a-z0-9]{1,16})?$/i),
        })
        .optional(),
});

const renaming = z.object({ from: z.string().min(1), to: z.string().min(1) });
const roomsMovedSchema = z.object({ rooms: z.array(renaming).min(1), groups: z.array(renaming).default([]) });

const chatAccounts = (domain: string) =>
    new ChatAccounts((method, path, data, token) => matrixProvider.call(method, path, data, token), domain);

/** A room URL's path, the part that names the room whatever host it was reached on. */
function roomPath(roomId: string): string {
    try {
        return new URL(roomId).pathname;
    } catch {
        return roomId;
    }
}

export class AdminController extends BaseHttpController {
    private readonly chatAccountJobs = new ChatAccountJobs(
        chatJobRecords((method, path, data, token) => matrixProvider.call(method, path, data, token)),
        undefined,
        (userId) => chatAccounts(MATRIX_DOMAIN ?? "").secure(userId)
    );

    constructor(app: Application, private readonly GRPC_MAX_MESSAGE_SIZE: number) {
        super(app);
    }

    routes(): void {
        this.receiveGlobalMessagePrompt();
        this.receiveRoomEditionPrompt();
        this.moveRoomValues();
        this.getRoomsList();
        this.getRoomsDetails();
        this.getPresence();
        this.dispatchGlobalEvent();
        this.dispatchExternalModuleEvent();
        this.banKickUser();
        this.chatAccount();
    }

    /**
     * The rooms open on the backs, with the number of users in each. Takes at most 1 second: a back that does not
     * answer by then is left out.
     */
    private async getOpenRooms(): Promise<Record<string, number>> {
        const rooms: Record<string, number> = {};
        for (const room of await this.describeOpenRooms()) {
            rooms[room.roomId] = room.nbUsers;
        }
        return rooms;
    }

    /** The open rooms as the backs describe them (users, bots, people's names). Same 1 second limit. */
    private async describeOpenRooms(): Promise<RoomDescription[]> {
        const roomClients = await apiClientRepository.getAllClients(this.GRPC_MAX_MESSAGE_SIZE);

        const promises: Promise<RoomsList>[] = [];
        for (const roomClient of roomClients) {
            promises.push(
                new Promise<RoomsList>((resolve, reject) => {
                    roomClient.getRooms(
                        {},
                        new Metadata(),
                        {
                            deadline: Date.now() + 1000,
                        },
                        (error, result) => {
                            if (error) {
                                reject(error);
                            } else {
                                resolve(result);
                            }
                        }
                    );
                })
            );
        }

        // Note: this call will take at most 1 second because we won't wait more for all the promises to resolve.
        const roomsListsResult = await Promise.allSettled(promises);

        const rooms: RoomDescription[] = [];

        for (const roomsListResult of roomsListsResult) {
            if (roomsListResult.status === "fulfilled") {
                rooms.push(...roomsListResult.value.roomDescription);
            } else {
                console.warn(
                    "One back server did not respond within one second to the call to 'getRooms': ",
                    roomsListResult.reason
                );
            }
        }

        return rooms;
    }

    /**
     * @openapi
     * /user/ban-kick:
     *   post:
     *     description: Sends a player just banned from a world to the ban screen, in each of the world's rooms they may
     *       be in. The request must be authenticated with the "admin-token" header.
     *     tags:
     *      - Admin endpoint
     *     parameters:
     *      - name: "authorization"
     *        in: "header"
     *        required: true
     *        type: "string"
     *        description: The token to be allowed to access this API (in ADMIN_API_TOKEN environment variable)
     *      - name: "userUuid"
     *        in: "body"
     *        description: "The UUID of the banned player"
     *        required: true
     *        type: "string"
     *      - name: "roomIds"
     *        in: "body"
     *        description: The rooms (full URLs) of the world, at most 500
     *        required: true
     *        type: array
     *        items:
     *          type: string
     *          example: "https://play.workadventu.re/@/foo/bar/baz"
     *      - name: "message"
     *        in: "body"
     *        description: "The message sent along the ban"
     *        required: false
     *        type: "string"
     *     responses:
     *       200:
     *         description: Will always return "ok".
     *         example: "ok"
     */
    banKickUser(): void {
        this.app.post("/user/ban-kick", [adminToken], async (req: Request, res: Response) => {
            debug(`AdminController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const body = validatePostQuery(
                req,
                res,
                z.object({
                    userUuid: z.string().min(1),
                    roomIds: z.array(z.string()).max(500),
                    message: z.string().optional(),
                })
            );

            if (body === undefined) {
                return;
            }

            // Only the rooms open right now: the player can't be in the others, and the back complains about each.
            // Rooms are matched by path (/@/universe/world/room), so the admin's idea of the play host need not
            // match the one players typed.
            const wanted = new Set(body.roomIds.map(roomPath));
            const openRoomIds = Object.keys(await this.getOpenRooms()).filter((roomId) => wanted.has(roomPath(roomId)));
            // A back that does not answer must not stop the others.
            const results = await Promise.allSettled(
                openRoomIds.map((roomId) =>
                    socketManager.emitBan(body.userUuid, body.message ?? "You have been banned", "banned", roomId)
                )
            );
            for (const result of results) {
                if (result.status === "rejected") {
                    console.warn("Could not send the ban to one room: ", result.reason);
                }
            }

            res.send("ok");
            return;
        });
    }

    /**
     * @openapi
     * /room/refresh:
     *   post:
     *     description: Forces anyone out of the room. The request must be authenticated with the "admin-token" header.
     *     tags:
     *      - Admin endpoint
     *     parameters:
     *      - name: "authorization"
     *        in: "header"
     *        required: true
     *        type: "string"
     *        description: The token to be allowed to access this API (in ADMIN_API_TOKEN environment variable)
     *      - name: "roomId"
     *        in: "body"
     *        description: "The ID (full URL) to the room"
     *        required: true
     *        type: "string"
     *     responses:
     *       200:
     *         description: Will always return "ok".
     *         example: "ok"
     */
    receiveRoomEditionPrompt(): void {
        this.app.post("/room/refresh", [adminToken], async (req: Request, res: Response) => {
            debug(`AdminController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const body = req.body;

            if (typeof body.roomId !== "string") {
                throw new Error("Incorrect roomId parameter");
            }
            const roomId: string = body.roomId;

            await apiClientRepository.getClient(roomId, this.GRPC_MAX_MESSAGE_SIZE).then((roomClient) => {
                return new Promise<void>((res, rej) => {
                    roomClient.sendRefreshRoomPrompt(
                        {
                            roomId,
                        },
                        (err) => {
                            if (err) {
                                rej(err);
                                return;
                            }
                            res();
                        }
                    );
                });
            });

            res.send("ok");

            return;
        });
    }

    /**
     * @openapi
     * /room/moved:
     *   post:
     *     description: Rooms were renamed, so the values saved for them follow. The request must be authenticated with the "admin-token" header.
     *     tags:
     *      - Admin endpoint
     *     parameters:
     *      - name: "authorization"
     *        in: "header"
     *        required: true
     *        type: "string"
     *        description: The token to be allowed to access this API (in ADMIN_API_TOKEN environment variable)
     *      - name: "rooms"
     *        in: "body"
     *        description: "Each renamed room as {from, to}, both paths such as /@/universe/world/room"
     *        required: true
     *        type: "array"
     *      - name: "groups"
     *        in: "body"
     *        description: "Each renamed room group as {from, to}, the group given in the map details"
     *        required: false
     *        type: "array"
     *     responses:
     *       200:
     *         description: The values are filed under the new names.
     *         example: "ok"
     */
    moveRoomValues(): void {
        this.app.post("/room/moved", [adminToken], async (req: Request, res: Response) => {
            debug(`AdminController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const body = roomsMovedSchema.safeParse(req.body);
            if (!body.success) {
                res.status(400).send("Invalid request: " + body.error.message);
                return;
            }
            const { rooms, groups } = body.data;

            // Every back shares one store, so any of them can move the values.
            const client = await apiClientRepository.getClient(rooms[0].to, this.GRPC_MAX_MESSAGE_SIZE);
            await new Promise<void>((resolve, reject) => {
                client.moveRoomVariables({ rooms, groups }, (err) => (err ? reject(err) : resolve()));
            });

            res.send("ok");
        });
    }

    /**
     * @openapi
     * /message:
     *   post:
     *     description: Sends a message (or a world full message) to a number of rooms.
     *     tags:
     *      - Admin endpoint
     *     parameters:
     *      - name: "authorization"
     *        in: "header"
     *        required: true
     *        type: "string"
     *        description: The token to be allowed to access this API (in ADMIN_API_TOKEN environment variable)
     *      - name: "text"
     *        in: "body"
     *        description: "The text of the message"
     *        required: true
     *        type: "string"
     *      - name: "type"
     *        in: "body"
     *        description: Either "capacity" or "message
     *        required: true
     *        type: "string"
     *      - name: "targets"
     *        in: "body"
     *        description: The list of room IDs to target
     *        required: true
     *        type: array
     *        items:
     *          type: string
     *          example: "https://play.workadventu.re/@/foo/bar/baz"
     *     responses:
     *       200:
     *         description: Will always return "ok".
     *         example: "ok"
     */
    receiveGlobalMessagePrompt(): void {
        this.app.post("/message", [adminToken], async (req: Request, res: Response) => {
            debug(`AdminController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const body = req.body;

            if (typeof body.text !== "string") {
                throw new Error("Incorrect text parameter");
            }
            if (body.type !== "capacity" && body.type !== "message") {
                throw new Error("Incorrect type parameter");
            }
            if (!body.targets || typeof body.targets !== "object") {
                throw new Error("Incorrect targets parameter");
            }
            const text: string = body.text;
            const type: string = body.type;
            const targets: string[] = body.targets;

            await Promise.all(
                targets.map((roomId) => {
                    return apiClientRepository.getClient(roomId, this.GRPC_MAX_MESSAGE_SIZE).then((roomClient) => {
                        return new Promise<void>((res, rej) => {
                            if (type === "message") {
                                roomClient.sendAdminMessageToRoom(
                                    {
                                        message: text,
                                        roomId: roomId,
                                        type: "", // TODO: what to put here?
                                    },
                                    (err) => {
                                        if (err) {
                                            rej(err);
                                            return;
                                        }
                                        res();
                                    }
                                );
                            } else if (type === "capacity") {
                                roomClient.sendWorldFullWarningToRoom(
                                    {
                                        roomId,
                                    },
                                    (err) => {
                                        if (err) {
                                            rej(err);
                                            return;
                                        }
                                        res();
                                    }
                                );
                            }
                        });
                    });
                })
            );

            res.send("ok");
        });
    }

    /**
     * @openapi
     * /rooms:
     *   get:
     *     description: Returns the list of all rooms, along the number of users in each room.
     *     tags:
     *      - Admin endpoint
     *     parameters:
     *      - name: "Authorization"
     *        in: "header"
     *        required: true
     *        type: "string"
     *        description: The token to be allowed to access this API (in ADMIN_API_TOKEN environment variable)
     *     responses:
     *       200:
     *         description: Will always return "ok".
     *         example: "{\"https://workadventu.re/@/company/world/room\": 24}"
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               additionalProperties:
     *                 type: integer
     */
    /**
     * @openapi
     * /presence:
     *   get:
     *     description: Who is connected to this pusher right now and in which rooms, for Orbit's "Live now". Signed-in
     *       players are listed with their status and Woka; guests and bots are only counted per room. Orbit filters it
     *       by what each viewer may see. The request must be authenticated with the "authorization" header.
     *     tags:
     *      - Admin endpoint
     *     parameters:
     *      - name: "authorization"
     *        in: "header"
     *        required: true
     *        type: "string"
     *        description: The token to be allowed to access this API (in ADMIN_API_TOKEN environment variable)
     *     responses:
     *       200:
     *         description: The live directory (generatedAt, users, rooms)
     */
    getPresence(): void {
        this.app.get("/presence", [adminToken], (req: Request, res: Response) => {
            res.setHeader("Cache-Control", "no-store");
            res.json(socketManager.friendsPresence.snapshot());
        });
    }

    getRoomsList(): void {
        this.app.get("/rooms", [adminToken], async (req: Request, res: Response) => {
            debug(`AdminController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const rooms = await this.getOpenRooms();

            res.setHeader("Content-Type", "application/json").send(JSON.stringify(rooms));
            return;
        });
    }

    /**
     * @openapi
     * /rooms/details:
     *   get:
     *     description: The open rooms with people and bots counted apart, and the people's names (one per account,
     *       A to Z), for the Discord report. The request must be authenticated with the "authorization" header.
     *     tags:
     *      - Admin endpoint
     *     responses:
     *       200:
     *         description: "{ [roomUrl]: { people, bots, names } }"
     */
    getRoomsDetails(): void {
        this.app.get("/rooms/details", [adminToken], async (req: Request, res: Response) => {
            debug(`AdminController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.setHeader("Cache-Control", "no-store");
            res.json(toRoomDetails(await this.describeOpenRooms()));
        });
    }

    /**
     * @openapi
     * /chat-account:
     *   post:
     *     description: The chat side of "Download my data" and of deleting an account. "lock" and "unlock" answer "done".
     *       "keep" and "erase" take a while and answer "working" until asked again after they finish. "messages" (paged by
     *       "cursor") and "files" answer what the person sent; POST /chat-account/file {id} answers one file's bytes.
     *       "messages" and "files" say "partial": true where an account that may be theirs was left out of the answer.
     *       "provider" names the sign-in service "subject" is from, by the chat server's own name for it: needed where that
     *       server offers more than one.
     *     tags:
     *      - Admin endpoint
     *     parameters:
     *      - name: "authorization"
     *        in: "header"
     *        required: true
     *        type: "string"
     *        description: The token to be allowed to access this API (in ADMIN_API_TOKEN environment variable)
     *     responses:
     *       200:
     *         description: '{ "state": "done" } or { "state": "working" }'
     *       409:
     *         description: A chat account that may be theirs (the one recorded, one only their address leads to, or one under
     *           a sign-in service that cannot be told from theirs) could not be checked as theirs, so that one was not read
     *           or changed. Any that is shown to be theirs was still locked, unlocked or closed
     */
    chatAccount(): void {
        this.app.post("/chat-account", [adminToken], async (req: Request, res: Response) => {
            const body = validatePostQuery(
                req,
                res,
                chatPersonSchema.extend({
                    action: z.enum(["lock", "unlock", "keep", "erase", "messages", "files"]),
                    cursor: z.object({ room: z.string(), from: z.string().optional() }).optional(),
                })
            );
            if (body === undefined) {
                return;
            }
            res.setHeader("Cache-Control", "no-store");
            const { action, cursor, ...person } = body;
            // No chat server, no chat account
            if (!MATRIX_API_URI) {
                res.json({ state: "done", chats: [], files: [] });
                return;
            }
            try {
                if (!MATRIX_DOMAIN) {
                    throw new Error("MATRIX_DOMAIN is not set");
                }
                const accounts = chatAccounts(MATRIX_DOMAIN);
                if (action === "lock" || action === "unlock") {
                    await accounts.lock(person, action === "lock");
                    res.json({ state: "done" });
                } else if (action === "messages") {
                    res.json({ state: "done", ...(await accounts.messages(person, cursor)) });
                } else if (action === "files") {
                    res.json({ state: "done", ...(await accounts.files(person)) });
                } else {
                    // A later erasure of the same sign-in has its own moment, so it is another job
                    const state = await this.chatAccountJobs.ask(
                        JSON.stringify([action, person.subject, person.createdBefore ?? null, person.provider ?? null]),
                        (guard) => accounts.remove(person, action === "erase", guard)
                    );
                    // Done, and what could not be done with it: Orbit keeps a note of that
                    res.json(typeof state === "string" ? { state } : { state: "done", ...state });
                }
            } catch (error) {
                this.chatAccountFailed(res, action, error);
            }
        });

        this.app.post("/chat-account/file", [adminToken], async (req: Request, res: Response) => {
            const body = validatePostQuery(req, res, chatFileSchema);
            if (body === undefined) {
                return;
            }
            const { id, stored, ...person } = body;
            try {
                let file: NodeJS.ReadableStream;
                if (stored) {
                    // A file a Brick keeps for them: Orbit, which keeps that record, says which and that it is theirs
                    const link = storedFileLink(stored, UPLOADER_URL, PUSHER_URL || FRONT_URL);
                    file = (await axios.get<NodeJS.ReadableStream>(link, { responseType: "stream", timeout: 60_000 }))
                        .data;
                } else if (
                    id &&
                    MATRIX_API_URI &&
                    MATRIX_DOMAIN &&
                    (await chatAccounts(MATRIX_DOMAIN).uploaded(person, id))
                ) {
                    file = await matrixProvider.downloadFile(MATRIX_DOMAIN, id);
                } else {
                    res.status(404).json({ error: "Not a file of theirs" });
                    return;
                }
                res.setHeader("Cache-Control", "no-store");
                res.setHeader("Content-Type", "application/octet-stream");
                pipeline(file, res, (error) => {
                    if (error) console.warn("A chat file stopped part way:", error.message);
                });
            } catch (error) {
                this.chatAccountFailed(res, "file", error);
            }
        });
    }

    private chatAccountFailed(res: Response, action: string, error: unknown): void {
        const message = error instanceof Error ? error.message : "Unknown failure";
        console.error(`A chat account request (${action}) failed:`, message);
        res.status(error instanceof NotTheirChatAccount ? 409 : 502).json({ error: message });
    }

    /**
     * @openapi
     * /global/event:
     *   post:
     *     description: Sends a scripting API event to ALL rooms.
     *     tags:
     *      - Admin endpoint
     *     parameters:
     *      - name: "authorization"
     *        in: "header"
     *        required: true
     *        type: "string"
     *        description: The token to be allowed to access this API (in ADMIN_API_TOKEN environment variable)
     *      - name: "name"
     *        in: "body"
     *        description: "The name of the event"
     *        required: true
     *        type: "string"
     *      - name: "data"
     *        in: "body"
     *        description: "The payload of the event"
     *        required: false
     *        type:
     *          oneOf:
     *          - type: "string"
     *            nullable: true
     *          - type: "object"
     *          - type: "array"
     *          - type: "number"
     *          - type: "boolean"
     *          - type: "integer"
     *     responses:
     *       200:
     *         description: Will always return "ok".
     *         example: "ok"
     */
    dispatchGlobalEvent(): void {
        this.app.post("/global/event", [adminToken], async (req: Request, res: Response) => {
            debug(`AdminController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const body = validatePostQuery(
                req,
                res,
                z.object({
                    name: z.string(),
                    data: z.unknown().optional(),
                })
            );

            if (body === undefined) {
                return;
            }

            const roomClients = await apiClientRepository.getAllClients(this.GRPC_MAX_MESSAGE_SIZE);

            const promises: Promise<void>[] = [];
            for (const roomClient of roomClients) {
                promises.push(
                    new Promise<void>((resolve, reject) => {
                        roomClient.dispatchGlobalEvent(
                            {
                                name: body.name,
                                value: body.data,
                            },
                            new Metadata(),
                            {
                                deadline: Date.now() + 1000,
                            },
                            (error, result) => {
                                if (error) {
                                    console.error("Error while dispatching global event: ", error);
                                    reject(error);
                                } else {
                                    resolve();
                                }
                            }
                        );
                    })
                );
            }

            // Note: this call will take at most 1 second because we won't wait more for all the promises to resolve.
            const results = await Promise.allSettled(promises);

            for (const roomsListResult of results) {
                if (roomsListResult.status === "rejected") {
                    console.warn(
                        "One back server did not respond within one second to the call to 'dispatchGlobalEvent': ",
                        roomsListResult.reason
                    );
                }
            }

            res.send("ok");
            return;
        });
    }

    dispatchExternalModuleEvent(): void {
        this.app.post("/external-module/event", [adminToken], async (req: Request, res: Response) => {
            debug(`AdminController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const body = req.body;
            try {
                if (typeof body.data.moduleId !== "string") {
                    throw new Error("Incorrect roomId parameter");
                }
                if (typeof body.data.message !== "object") {
                    throw new Error("Incorrect message parameter");
                }
                if (typeof body.data.recipientUuid !== "string") {
                    throw new Error("Incorrect recipientUuid parameter");
                }
                if (typeof body.data.moduleId !== "string") {
                    throw new Error("Incorrect moduleId parameter");
                }

                const roomId: string = body.data.roomId;
                const moduleId: string = body.data.moduleId;
                const recipientUuid: string = body.data.recipientUuid;
                const message: unknown = body.data.message;

                await apiClientRepository.getClient(roomId, this.GRPC_MAX_MESSAGE_SIZE).then((roomClient) => {
                    return new Promise<void>((res, rej) => {
                        roomClient.dispatchExternalModuleMessage(
                            {
                                moduleId,
                                roomId,
                                recipientUuid,
                                message,
                            },
                            (err) => {
                                if (err) {
                                    rej(err);
                                    return;
                                }
                                res();
                            }
                        );
                    });
                });
            } catch (err) {
                console.error("dispatchExternalModuleEvent => error: " + err, { cause: err });
                res.status(500).send({ cause: err });
                return;
            }

            res.send("ok");
            return;
        });
    }
}
