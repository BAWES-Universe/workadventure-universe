import { createHash } from "crypto";
import { EventEmitter } from "events";
import { Metadata } from "@grpc/grpc-js";
import * as Sentry from "@sentry/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WAMFileFormat } from "@workadventure/map-editor";
import { mapFetcher } from "@workadventure/map-editor/src/MapFetcher";
import type {
    EditMapCommandsArrayMessage,
    ServerToClientMessage,
    UpdateMapToNewestWithKeyMessage,
} from "@workadventure/messages";
import { JoinRoomMessage, RoomJoinedMessage } from "@workadventure/messages";
import type { ITiledMap } from "@workadventure/tiled-map-type-guard";
import axios, { AxiosError, type AxiosResponse } from "axios";
import * as EnvironmentVariable from "../src/Enum/EnvironmentVariable";
import type { UserSocket } from "../src/Model/User";
import { roomManager } from "../src/RoomManager";
import { adminApi } from "../src/Services/AdminApi";
import { socketManager, SocketManager } from "../src/Services/SocketManager";

type SyncCallback = (error: Error | null, result?: EditMapCommandsArrayMessage) => void;
type Sync = (
    request: UpdateMapToNewestWithKeyMessage,
    metadataOrCallback: Metadata | SyncCallback,
    options?: { deadline: number },
    callback?: SyncCallback
) => EventEmitter;
const sync = vi.fn<Sync>();
type Edit = (request: unknown, done: (error: null, result: unknown) => void) => void;
const edit = vi.fn<Edit>();
// What map-storage answers to an upload notice. With `held`, the test gives each answer itself.
const notice = vi.hoisted(() => ({
    error: null as Error | null,
    silent: false,
    held: null as ((error: Error | null) => void)[] | null,
}));
function syncReply(
    result: EditMapCommandsArrayMessage | Error = { editMapCommands: [] },
    confirmation?: string | null
): Sync {
    return (_request, metadataOrCallback, _options, callback) => {
        const call = new EventEmitter();
        queueMicrotask(() => {
            const done = typeof metadataOrCallback === "function" ? metadataOrCallback : callback;
            if (result instanceof Error) return done?.(result);
            if (metadataOrCallback instanceof Metadata && confirmation !== null) {
                const response = new Metadata();
                response.set("x-wam-verified-sha256", confirmation ?? metadataOrCallback.get("x-wam-sha256")[0]);
                call.emit("metadata", response);
            }
            done?.(null, result);
        });
        return call;
    };
}
vi.mock("@sentry/node", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    captureMessage: vi.fn(),
}));
vi.mock("../src/Services/MapStorageClient", () => ({
    getMapStorageClient: () => ({
        handleUpdateMapToNewestMessage: sync,
        handleEditMapCommandWithKeyMessage: edit,
        handleClearAfterUpload: (_request: unknown, done: (error: Error | null) => void) => {
            if (notice.held) notice.held.push(done);
            else if (!notice.silent) done(notice.error);
        },
    }),
}));

vi.mock("../src/Enum/EnvironmentVariable", async (importOriginal) => ({
    ...(await importOriginal<typeof EnvironmentVariable>()),
    ADMIN_API_URL: "https://admin.example.test/",
    get PUBLIC_MAP_STORAGE_URL() {
        return "https://maps.example.test";
    },
    get INTERNAL_MAP_STORAGE_URL() {
        return "http://storage:3000";
    },
    PUBLIC_MAP_STORAGE_PREFIX: "/files",
}));

const roomId = "https://play.example.test/@/acme/main/lobby";
const bare = { group: "acme/main", mapUrl: "https://maps.example.test/old.tmj", editable: false };
const restored = { group: bare.group, wamUrl: "https://maps.example.test/lobby/map.wam", editable: true };
const tmj = {
    tilesets: [],
    layers: [
        {
            type: "objectgroup",
            objects: [
                { class: "variable", name: "score", properties: [{ name: "default", value: 1 }] },
                {
                    class: "area",
                    properties: [
                        { name: "bbbMeeting", value: "office" },
                        { name: "bbbMeetingAdminTag", value: "staff" },
                    ],
                },
            ],
        },
    ],
} as unknown as ITiledMap;
const wam: WAMFileFormat = {
    version: "1.0.0",
    mapUrl: "./floor.tmj",
    settings: { megaphone: { enabled: false } },
    entityCollections: [],
    entities: {},
    areas: [
        {
            id: "office",
            name: "Office",
            visible: true,
            x: 0,
            y: 0,
            width: 128,
            height: 128,
            properties: [{ id: "max", type: "maxUsersInAreaPropertyData", maxUsers: 2 }],
        },
    ],
};

describe("GameRoom after a map-storage restart", () => {
    beforeEach(() => {
        sync.mockReset().mockImplementation(syncReply());
        // These rooms lost their WAM because map-storage was restarting: its ping does not answer.
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("map-storage is restarting"));
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("sends unknown area rights on the first fallback join and updates that resident after recovery", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const { room, user } = await socketManager.handleJoinRoom(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({
                roomId: roomId + "-policy",
                userUuid: "resident",
                positionMessage: { x: 32, y: 32 },
            })
        );
        expect(write.mock.calls[0][0]).toMatchObject({
            message: { roomJoinedMessage: { megaphoneSettings: { areaSpacesUnknown: true } } },
        });
        const visitor = { uuid: "visitor", tags: [], canEdit: false };
        expect((await room.getAreaSpacePolicyFor({ ...visitor, canEdit: true })).areaSpacesUnknown).toBe(false);
        expect((await room.getAreaSpacePolicyFor({ ...visitor, tags: ["bot"] })).areaSpacesUnknown).toBe(false);
        expect((await room.getAreaSpacePolicyFor({ ...visitor, tags: ["bot", "voice-bot"] })).areaSpacesUnknown).toBe(
            true
        );
        await vi.advanceTimersByTimeAsync(2000);
        expect((await room.getAreaSpacePolicyFor(user)).areaSpacesUnknown).toBe(true);
        details.mockResolvedValue(restored);
        await vi.advanceTimersByTimeAsync(4000);
        const update = write.mock.calls.find(([{ message }]) => message?.$case === "batchMessage");
        expect(update?.[0]).toMatchObject({
            message: {
                batchMessage: { payload: [{ message: { megaphoneSettingsMessage: { areaSpacesUnknown: false } } }] },
            },
        });
        socketManager.leaveRoom(room, user);
    });

    it.each(["getObjectSounds", "getAreaSpacePolicyFor"] as const)(
        "does not let a join reply put unknown rights back over a recovery finished during %s",
        async (step) => {
            const id = `${roomId}-join-during-${step}`;
            const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
            vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
            vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
            const room = await socketManager.getOrCreateRoom(id);
            let release = () => {};
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            // The join takes its answer, then waits while the room recovers
            const original = room[step].bind(room) as (...args: unknown[]) => Promise<unknown>;
            const held = vi.spyOn(room, step).mockImplementationOnce((async (...args: unknown[]) => {
                const answer = await original(...args);
                await gate;
                return answer;
            }) as never);
            const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
            const joining = socketManager.handleJoinRoom(
                { write, writable: true } as unknown as UserSocket,
                JoinRoomMessage.fromPartial({
                    roomId: id,
                    userUuid: "resident",
                    positionMessage: { x: 32, y: 32 },
                })
            );
            await vi.waitFor(() => expect(held).toHaveBeenCalled());
            details.mockResolvedValue(restored);
            await socketManager.getOrCreateRoom(id);
            expect(room.wamUrl).toBe(restored.wamUrl);
            release();
            const { user } = await joining;

            // What the pusher ends up with: it applies the messages in the order they were sent
            const unknown = write.mock.calls.flatMap(([{ message }]) => {
                if (message?.$case === "roomJoinedMessage") {
                    return [message.roomJoinedMessage.megaphoneSettings?.areaSpacesUnknown];
                }
                if (message?.$case !== "batchMessage") return [];
                return message.batchMessage.payload.flatMap(({ message: sub }) =>
                    sub?.$case === "megaphoneSettingsMessage" ? [sub.megaphoneSettingsMessage.areaSpacesUnknown] : []
                );
            });
            expect(unknown.at(-1)).toBe(false);
            socketManager.leaveRoom(room, user);
        }
    );

    const joinAs = async (id: string) => {
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const { room, user } = await socketManager.handleJoinRoom(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId: id, userUuid: "resident", positionMessage: { x: 32, y: 32 } })
        );
        return { room, user, write };
    };

    it("gives a joiner the object sounds as they are after the area rules are read", async () => {
        const id = roomId + "-join-sounds";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await socketManager.getOrCreateRoom(id);
        const sound = { entityId: "radio", propertyId: "sound" };
        let playing: Awaited<ReturnType<typeof room.getObjectSounds>> = [];
        vi.spyOn(room, "getObjectSounds").mockImplementation(() => Promise.resolve(playing));
        const read = room.getAreaSpacePolicyFor.bind(room);
        // Somebody starts a sound while the joiner's area rules are being read
        vi.spyOn(room, "getAreaSpacePolicyFor").mockImplementationOnce((who) => {
            playing = [sound as (typeof playing)[number]];
            return read(who);
        });

        const { user, write } = await joinAs(id);

        expect(write.mock.calls[0][0]).toMatchObject({
            message: { roomJoinedMessage: { objectSounds: [sound] } },
        });
        socketManager.leaveRoom(room, user);
    });

    it("stops reading for a join when the area rules keep changing, refusing until a broadcast says", async () => {
        const id = roomId + "-join-busy";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await socketManager.getOrCreateRoom(id);
        let version = 0;
        vi.spyOn(room, "areaPolicyVersion", "get").mockImplementation(() => version);
        const read = room.getAreaSpacePolicyFor.bind(room);
        const reads = vi.spyOn(room, "getAreaSpacePolicyFor").mockImplementation((who) => {
            // Bounded, so that a join with no limit of its own fails here instead of hanging
            if (version < 20) version++;
            return read(who);
        });

        const { user, write } = await joinAs(id);

        expect(write.mock.calls[0][0]).toMatchObject({
            message: { roomJoinedMessage: { megaphoneSettings: { areaSpacesUnknown: true } } },
        });
        await vi.waitFor(() =>
            expect(write.mock.calls.at(-1)?.[0]).toMatchObject({
                message: {
                    batchMessage: {
                        payload: [{ message: { megaphoneSettingsMessage: { areaSpacesUnknown: false } } }],
                    },
                },
            })
        );
        // Five for the join, one for the broadcast
        expect(reads).toHaveBeenCalledTimes(6);
        socketManager.leaveRoom(room, user);
    });

    it("keeps the resident and restores the saved areas, map and settings without waiting for another join", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockRejectedValueOnce(new Error("503"))
            .mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        expect(room.wamUrl).toBeUndefined();
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const resident = await room.join(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId, userUuid: "resident", positionMessage: { x: 32, y: 32 } })
        );
        // The join reply, as SocketManager sends it.
        resident.write({ $case: "roomJoinedMessage", roomJoinedMessage: RoomJoinedMessage.fromPartial({}) });
        await vi.advanceTimersByTimeAsync(2000);
        expect(room.wamUrl).toBeUndefined();
        await vi.advanceTimersByTimeAsync(4000);

        expect(room.wamUrl).toBe(restored.wamUrl);
        expect(room.mapUrl).toBe("https://maps.example.test/lobby/floor.tmj");
        expect(room.wamSettings).toEqual(wam.settings);
        expect(room.getUserByUuid("resident")).toBe(resident);
        expect(room.getAreaPropertyVariables()).toMatchObject([{ areaId: "office", propertyId: "max", value: "1" }]);
        expect(manager.getLoadedRoomsByWamUrl([restored.wamUrl])).toEqual([room]);
        expect(write.mock.calls.some(([{ message }]) => message?.$case === "refreshRoomMessage")).toBe(true);
        await vi.advanceTimersByTimeAsync(120000);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(details).toHaveBeenCalledTimes(3);
        expect(read).toHaveBeenCalledTimes(4);
    });

    it("slows background retries but still rechecks a fallback once across concurrent lookups", async () => {
        vi.useFakeTimers();
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const read = vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        await room.join(
            { write: vi.fn(), writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId, userUuid: "bot-1", tag: ["bot"], positionMessage: { x: 32, y: 32 } })
        );
        await vi.advanceTimersByTimeAsync(90000);
        expect(details).toHaveBeenCalledTimes(7);
        expect(read).not.toHaveBeenCalled();
        details.mockClear().mockResolvedValue(restored);
        const [first, second] = await Promise.all([manager.getOrCreateRoom(roomId), manager.getOrCreateRoom(roomId)]);
        expect(first).toBe(room);
        expect(second).toBe(room);
        expect(first.wamUrl).toBe(restored.wamUrl);
        expect(details).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(3);
    });

    it("reports a room still without its WAM at the 90-second retry", async () => {
        vi.useFakeTimers();
        const report = vi.mocked(Sentry.captureMessage);
        report.mockClear();
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const room = await manager.getOrCreateRoom(roomId);
        const user = await room.join(
            { write: vi.fn(), writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId, userUuid: "bot-1", tag: ["bot"], positionMessage: { x: 32, y: 32 } })
        );
        await vi.advanceTimersByTimeAsync(89_000);
        expect(report).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(report).toHaveBeenCalledExactlyOnceWith("A room has no WAM address: its restricted areas stay closed", {
            level: "error",
            extra: { roomUrl: roomId },
        });
        room.leave(user);
    });

    it("restores a resident's areas after a long outage without another join", async () => {
        vi.useFakeTimers();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await new SocketManager().getOrCreateRoom(roomId);
        await room.join(
            { write: vi.fn(), writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId, userUuid: "resident", positionMessage: { x: 32, y: 32 } })
        );
        await vi.advanceTimersByTimeAsync(300000);
        expect(room.wamUrl).toBeUndefined();
        details.mockClear().mockResolvedValue(restored);
        await vi.advanceTimersByTimeAsync(120000);
        expect(room.wamUrl).toBe(restored.wamUrl);
        expect(details).toHaveBeenCalledOnce();
    });

    it("starts a single recovery loop on a later join and stops it when the last resident leaves", async () => {
        vi.useFakeTimers();
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        await manager.readVariable(roomId, "score");
        await vi.advanceTimersByTimeAsync(300000);
        expect(details).toHaveBeenCalledOnce();
        const room = await manager.getOrCreateRoom(roomId);
        const join = (userUuid: string, x: number) =>
            room.join(
                { write: vi.fn(), writable: true } as unknown as UserSocket,
                JoinRoomMessage.fromPartial({ roomId, userUuid, positionMessage: { x, y: 32 } })
            );
        const first = await join("first", 32);
        await vi.advanceTimersByTimeAsync(1000);
        const last = await join("bot-last", 500);
        details.mockClear();
        await vi.advanceTimersByTimeAsync(2500);
        expect(details).toHaveBeenCalledOnce();
        manager.leaveRoom(room, first);
        await vi.advanceTimersByTimeAsync(2500);
        expect(details).toHaveBeenCalledTimes(2);
        manager.leaveRoom(room, last);
        expect(manager.getWorlds().has(roomId)).toBe(false);
        await vi.advanceTimersByTimeAsync(300000);
        expect(details).toHaveBeenCalledTimes(2);
    });

    it("discards an old WAM as soon as a new map selection starts, even while its details are pending", async () => {
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const room = await manager.getOrCreateRoom(roomId);
        const refresh = vi.spyOn(room, "sendRefreshRoomMessageToUsers");
        const newer = { ...bare, mapUrl: "https://maps.example.test/new.tmj" };
        let finishSelection!: (value: typeof newer) => void;
        const selection = new Promise<typeof newer>((resolve) => {
            finishSelection = resolve;
        });
        let change!: Promise<number>;
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockImplementationOnce(() => {
                // Orbit starts switching maps while storage is answering the earlier request.
                details.mockReturnValueOnce(selection);
                change = room.incrementVersion();
                return Promise.resolve(wam);
            })
            .mockResolvedValue({ ...wam, mapUrl: newer.mapUrl });

        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(room.wamUrl).toBeUndefined();
        expect(room.getAreaPropertyVariables()).toEqual([]);
        expect(refresh).not.toHaveBeenCalled();
        // A second lookup during the selection must not attach the previous overlay either.
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(read).toHaveBeenCalledTimes(1);
        finishSelection(newer);
        await change;
        expect(room.mapUrl).toBe(newer.mapUrl);
        expect((await manager.getOrCreateRoom(roomId)).wamUrl).toBe(restored.wamUrl);
        expect(read).toHaveBeenCalledTimes(4);
    });

    it("keeps an existing room usable when either recovery request fails and retries on the next lookup", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails")
            .mockResolvedValueOnce(bare)
            .mockRejectedValueOnce(new Error("timeout"))
            .mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockRejectedValueOnce(new Error("503")).mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(room.wamUrl).toBeUndefined();
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(room.wamUrl).toBe(restored.wamUrl);
    });

    it.each([true, false])(
        "only reloads a same-URL TMJ and its dependent caches after failure (failed: %s)",
        async (failed) => {
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const manager = new SocketManager();
            vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
            vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue({ ...wam, mapUrl: bare.mapUrl });
            const read = vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
            if (failed) read.mockRejectedValueOnce(new Error("503"));
            const room = await manager.getOrCreateRoom(roomId);
            expect((await room.getVariablesForTags([])).get("score")).toBe(failed ? undefined : "1");
            expect(await room.getModeratorTagForBbbMeeting("office")).toBe(failed ? undefined : "staff");
            if (!failed) await room.setVariable("score", "42", "RoomApi");

            await manager.getOrCreateRoom(roomId);
            expect(room.wamUrl).toBe(restored.wamUrl);
            expect((await room.getVariablesForTags([])).get("score")).toBe(failed ? "1" : "42");
            expect(await room.getModeratorTagForBbbMeeting("office")).toBe("staff");
            expect(read).toHaveBeenCalledTimes(failed ? 2 : 1);
        }
    );

    it("keeps the area policy unknown across a selection timeout until the WAM is synchronized", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockRejectedValueOnce(new Error("503")).mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);
        const player = { uuid: "resident", canEdit: false, tags: [] };
        expect((await room.getAreaSpacePolicyFor(player)).areaSpacesUnknown).toBe(true);
        const controller = new AbortController();
        const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
        details.mockRejectedValueOnce(new Error("timeout"));
        await expect(room.incrementVersion()).rejects.toThrow("timeout");
        expect(timeout).toHaveBeenCalledWith(10000);
        expect(details).toHaveBeenLastCalledWith(roomId, controller.signal);
        expect((await room.getAreaSpacePolicyFor(player)).areaSpacesUnknown).toBe(true);
        expect((await room.getAreaSpacePolicyFor({ ...player, canEdit: true })).areaSpacesUnknown).toBe(false);
        expect((await room.getAreaSpacePolicyFor({ ...player, tags: ["bot"] })).areaSpacesUnknown).toBe(false);
        expect((await manager.getOrCreateRoom(roomId)).wamUrl).toBe(restored.wamUrl);
        expect((await room.getAreaSpacePolicyFor(player)).areaSpacesUnknown).toBe(false);
    });

    it("keeps a fallback joinable until command sync can serve the recovered snapshot", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue({ ...wam, lastCommandId: "last" });
        vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
        const room = await socketManager.getOrCreateRoom(roomId);
        sync.mockImplementationOnce(syncReply(new Error("14 UNAVAILABLE")));
        const join = (userUuid: string) =>
            socketManager.handleJoinRoom(
                { write: vi.fn(), writable: true } as unknown as UserSocket,
                JoinRoomMessage.fromPartial({
                    roomId,
                    userUuid,
                    lastCommandId: "client",
                    positionMessage: { x: 32, y: 32 },
                })
            );
        const first = await join("resident");
        expect(first.room).toBe(room);
        expect(room.wamUrl).toBeUndefined();
        expect((await room.getAreaSpacePolicyFor(first.user)).areaSpacesUnknown).toBe(true);
        expect(sync.mock.calls[0][0].updateMapToNewestMessage?.commandId).toBe("last");
        expect(sync.mock.calls[0][2]?.deadline).toBeDefined();
        sync.mockImplementationOnce(syncReply({ editMapCommands: [{ id: "newer", editMapMessage: undefined }] }));
        await socketManager.getOrCreateRoom(roomId);
        expect(room.wamUrl).toBeUndefined();
        const next = await join("next");
        expect(next.room.wamUrl).toBe(restored.wamUrl);
        expect((await room.getAreaSpacePolicyFor(first.user)).areaSpacesUnknown).toBe(false);
        expect(sync.mock.calls.at(-1)?.[0].updateMapToNewestMessage?.commandId).toBe("client");
        // The manager is shared: a room left open here would take the next case's fetches.
        socketManager.leaveRoom(room, first.user);
        socketManager.leaveRoom(room, next.user);
    });

    it.each([null, "0".repeat(64)])(
        "keeps rights unknown until storage confirms the exact digest (reply %s)",
        async (reply) => {
            const manager = new SocketManager();
            vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
            const read = vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
            const room = await manager.getOrCreateRoom(roomId);
            const player = { uuid: "visitor", canEdit: false, tags: [] };
            sync.mockImplementationOnce(syncReply(undefined, reply));
            await manager.getOrCreateRoom(roomId);
            expect(room.wamUrl).toBeUndefined();
            expect((await room.getAreaSpacePolicyFor(player)).areaSpacesUnknown).toBe(true);
            expect(read).toHaveBeenCalledTimes(1);
            await manager.getOrCreateRoom(roomId);
            expect(room.wamUrl).toBe(restored.wamUrl);
            expect((await room.getAreaSpacePolicyFor(player)).areaSpacesUnknown).toBe(false);
        }
    );

    it("rejects a replacement that changed area rules while clearing the command queue", async () => {
        const manager = new SocketManager();
        const wamUrl = "https://maps.example.test/files/lobby/map.wam?tenant=acme";
        vi.spyOn(adminApi, "fetchMapDetails")
            .mockResolvedValueOnce(bare)
            .mockResolvedValue({ ...restored, wamUrl });
        const meeting = { id: "call", type: "livekitRoomProperty", roomName: "Office" };
        const staff = { id: "access", type: "restrictedRightsPropertyData", readTags: ["staff"], writeTags: [] };
        const open = { ...wam, areas: [{ ...wam.areas[0], properties: [meeting] }] };
        const closed = { ...wam, areas: [{ ...wam.areas[0], properties: [meeting, staff] }] };
        // Same URL and last command ID. Exercise the real map fetcher's internal URL rewrite.
        const http = vi
            .spyOn(axios, "get")
            .mockResolvedValueOnce({ data: open })
            .mockImplementation(() => Promise.resolve({ data: structuredClone(closed) }));
        const room = await manager.getOrCreateRoom(roomId);
        const player = { uuid: "visitor", canEdit: false, tags: [] };
        await manager.getOrCreateRoom(roomId);
        expect(room.wamUrl).toBeUndefined();
        expect((await room.getAreaSpacePolicyFor(player)).areaSpacesUnknown).toBe(true);
        expect(http.mock.invocationCallOrder[0]).toBeLessThan(sync.mock.invocationCallOrder[0]);
        expect(http.mock.invocationCallOrder[1]).toBeGreaterThan(sync.mock.invocationCallOrder[0]);
        expect(sync.mock.calls[0][0].mapKey).toBe(wamUrl);
        const metadata = sync.mock.calls[0][1] as Metadata;
        expect(metadata.get("x-wam-sha256")).toEqual([createHash("sha256").update(JSON.stringify(open)).digest("hex")]);
        expect(http.mock.calls[0][0]).toBe("http://storage:3000/lobby/map.wam?tenant=acme");
        expect(http.mock.calls[1][0]).toMatch(/^http:\/\/storage:3000\/lobby\/map\.wam\?tenant=acme&.+/);
        expect(http.mock.calls[1][0]).not.toContain("_wamCheck");

        await manager.getOrCreateRoom(roomId);
        expect(http.mock.calls[3][0]).not.toBe(http.mock.calls[1][0]);
        expect(room.wamUrl).toBe(wamUrl);
        const policy = await room.getAreaSpacePolicyFor(player);
        expect(policy.areaSpacesUnknown).toBe(false);
        expect(policy.refusedAreaSpaces).toHaveLength(1);
    });

    it("applies rules written after recovery confirmed the file, and again on an upload notice", async () => {
        const id = roomId + "-late-write";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const meeting = { id: "call", type: "livekitRoomProperty" as const, roomName: "Office" };
        const staff = {
            id: "access",
            type: "restrictedRightsPropertyData" as const,
            readTags: ["staff"],
            writeTags: [],
        };
        const open: WAMFileFormat = { ...wam, areas: [{ ...wam.areas[0], properties: [meeting] }] };
        const closed: WAMFileFormat = { ...wam, areas: [{ ...wam.areas[0], properties: [meeting, staff] }] };
        // The two reads recovery compares see the open area; the file is restricted right after them.
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockResolvedValueOnce(open)
            .mockResolvedValueOnce(open)
            .mockResolvedValue(closed);
        const room = await socketManager.getOrCreateRoom(id);
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const visitor = await room.join(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId: id, userUuid: "visitor", positionMessage: { x: 500, y: 32 } })
        );
        const refusedSpaces = () =>
            write.mock.calls
                .flatMap(([{ message }]) => (message?.$case === "batchMessage" ? message.batchMessage.payload : []))
                .map(({ message }) =>
                    message?.$case === "megaphoneSettingsMessage"
                        ? message.megaphoneSettingsMessage.refusedAreaSpaces.length
                        : undefined
                )
                .at(-1);

        await socketManager.getOrCreateRoom(id);
        expect(room.wamUrl).toBe(restored.wamUrl);
        expect(refusedSpaces()).toBe(1);
        expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toHaveLength(1);

        read.mockResolvedValue(open);
        roomManager.handleMapStorageUploadMapDetected({ request: { wamUrl: restored.wamUrl } } as Parameters<
            typeof roomManager.handleMapStorageUploadMapDetected
        >[0]);
        await vi.waitFor(() => expect(refusedSpaces()).toBe(0));
        expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toEqual([]);
        socketManager.leaveRoom(room, visitor);
    });

    it("publishes the confirmed snapshot, not an older copy served at the ordinary address", async () => {
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const staff = { id: "access", type: "restrictedRightsPropertyData", readTags: ["staff"], writeTags: [] };
        const meeting = { id: "call", type: "livekitRoomProperty", roomName: "Office" };
        const open = { ...wam, areas: [{ ...wam.areas[0], properties: [meeting] }] } as WAMFileFormat;
        const closed = { ...wam, areas: [{ ...wam.areas[0], properties: [meeting, staff] }] } as WAMFileFormat;
        // The first read and the confirmed ones see the restriction. Another instance's resident copy does not.
        vi.spyOn(mapFetcher, "fetchWamFile")
            .mockResolvedValueOnce(closed)
            .mockImplementation((url) => Promise.resolve(url.includes("_wamRetry") ? closed : open));
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);
        const player = { uuid: "visitor", canEdit: false, tags: [] };
        expect(room.wamUrl).toBe(restored.wamUrl);
        expect((await room.getAreaSpacePolicyFor(player)).refusedAreaSpaces).toHaveLength(1);
    });

    it("keeps areas closed until a read made once the room has its address succeeds", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockResolvedValueOnce(wam)
            .mockResolvedValueOnce(wam)
            .mockRejectedValue(new Error("503"));
        const room = await manager.getOrCreateRoom(roomId);
        const refresh = vi.spyOn(room, "sendRefreshRoomMessageToUsers");
        await manager.getOrCreateRoom(roomId);
        expect(room.wamUrl).toBe(restored.wamUrl);
        expect(refresh).toHaveBeenCalledOnce();
        const player = { uuid: "visitor", canEdit: false, tags: [] };
        // The copy read before the room had its address may be superseded: it is not published.
        expect((await room.getAreaSpacePolicyFor(player)).areaSpacesUnknown).toBe(true);
        // Nor does it decide who may talk across an area's edge.
        expect(room.getAreaPropertyVariables()).toEqual([]);

        read.mockResolvedValue(wam);
        expect((await room.getAreaSpacePolicyFor(player)).areaSpacesUnknown).toBe(false);
        await vi.waitFor(() => expect(room.getAreaPropertyVariables()).toHaveLength(1));
    });

    it("still shows the TMJ of a replaced file when a map switch during the read fails", async () => {
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const read = vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);

        let answer: (file: WAMFileFormat) => void = () => undefined;
        read.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const reload = room.reloadWamRules();
        vi.spyOn(mapFetcher, "getMapUrl").mockRejectedValueOnce(new Error("503"));
        await expect(room.incrementVersion()).rejects.toThrow("503");
        answer({ ...wam, mapUrl: "./replaced.tmj" });
        await reload;
        expect(room.mapUrl).toBe(new URL("./replaced.tmj", restored.wamUrl).toString());
    });

    it("removes a room whose last listener leaves, and takes a second report of it", async () => {
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const listener = { write: vi.fn() } as unknown as Parameters<SocketManager["addRoomListener"]>[0];
        await manager.addRoomListener(listener, roomId);
        const room = await manager.getOrCreateRoom(roomId);

        await manager.removeRoomListener(listener, roomId);
        await expect(manager.removeRoomListener(listener, roomId)).resolves.toBeUndefined();
        expect(await manager.getOrCreateRoom(roomId)).not.toBe(room);
    });

    it("shows the TMJ of a replaced file, unless the room's map was switched during the read", async () => {
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const read = vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);

        read.mockResolvedValue({ ...wam, mapUrl: "./replaced.tmj" });
        room.reloadReplacedWam();
        await vi.waitFor(() => expect(room.mapUrl).toBe(new URL("./replaced.tmj", restored.wamUrl).toString()));

        let answer: (file: WAMFileFormat) => void = () => undefined;
        read.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const reload = room.reloadWamRules();
        vi.spyOn(mapFetcher, "getMapUrl").mockResolvedValue("https://maps.example.test/switched.tmj");
        await room.incrementVersion();
        answer({ ...wam, mapUrl: "./stale.tmj" });
        await reload;
        expect(room.mapUrl).toBe("https://maps.example.test/switched.tmj");
    });

    it("takes the broadcast settings from a replaced file, unless the room changed them since", async () => {
        const id = roomId + "-megaphone";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        const read = vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await socketManager.getOrCreateRoom(id);
        const user = await room.join(
            { write: vi.fn(), writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId: id, userUuid: "resident", positionMessage: { x: 32, y: 32 } })
        );
        const notice = () =>
            roomManager.handleMapStorageUploadMapDetected({ request: { wamUrl: restored.wamUrl } } as Parameters<
                typeof roomManager.handleMapStorageUploadMapDetected
            >[0]);

        const replaced: WAMFileFormat = { ...wam, settings: { megaphone: { enabled: true, title: "peer" } } };
        // A copy for each read, as from a real fetch: the room writes a settings edit into the one it holds.
        read.mockImplementation(() => Promise.resolve(structuredClone(replaced)));
        notice();
        await vi.waitFor(() => expect(room.wamSettings).toEqual(replaced.settings));

        // The room's own edit lands while the next replacement is still being read.
        let answer!: (file: WAMFileFormat) => void;
        read.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        read.mockClear();
        notice();
        await vi.waitFor(() => expect(read).toHaveBeenCalled());
        edit.mockImplementationOnce((_request, done) =>
            done(null, {
                id: "mine",
                editMapMessage: {
                    message: {
                        $case: "updateWAMSettingsMessage",
                        updateWAMSettingsMessage: {
                            message: {
                                $case: "updateMegaphoneSettingMessage",
                                updateMegaphoneSettingMessage: { enabled: false, title: "mine" },
                            },
                        },
                    },
                },
            })
        );
        room.forwardEditMapCommandMessage(user, { id: "mine", editMapMessage: undefined });
        await vi.waitFor(() => expect(room.wamSettings?.megaphone?.title).toBe("mine"));
        expect(replaced.settings?.megaphone?.title).toBe("peer");
        answer(structuredClone(replaced));
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
        expect(room.wamSettings?.megaphone?.title).toBe("mine");
        socketManager.leaveRoom(room, user);
    });

    it("keeps a broadcast setting changed while recovery looks for a later write", async () => {
        const id = roomId + "-megaphone-recovery";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const mine = { megaphone: { enabled: true, title: "mine" } };
        // Another writer's file, read just before the room's own edit reached it.
        const before: WAMFileFormat = { ...structuredClone(wam), areas: [] };
        let answer!: (file: WAMFileFormat) => void;
        // A copy for each read, as from a real fetch: the room writes a settings edit into the one it holds.
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockResolvedValueOnce(structuredClone(wam))
            .mockResolvedValueOnce(structuredClone(wam))
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            )
            .mockResolvedValue({ ...before, settings: mine });
        const room = await socketManager.getOrCreateRoom(id);
        const user = await room.join(
            { write: vi.fn(), writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId: id, userUuid: "resident", positionMessage: { x: 32, y: 32 } })
        );
        const recovery = room.recoverWamIfMissing();
        await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));

        edit.mockImplementationOnce((_request, done) =>
            done(null, {
                id: "mine",
                editMapMessage: {
                    message: {
                        $case: "updateWAMSettingsMessage",
                        updateWAMSettingsMessage: {
                            message: {
                                $case: "updateMegaphoneSettingMessage",
                                updateMegaphoneSettingMessage: mine.megaphone,
                            },
                        },
                    },
                },
            })
        );
        room.forwardEditMapCommandMessage(user, { id: "mine", editMapMessage: undefined });
        await vi.waitFor(() => expect(room.wamSettings?.megaphone?.title).toBe("mine"));
        answer(before);
        await recovery;

        expect(room.wamSettings?.megaphone?.title).toBe("mine");
        socketManager.leaveRoom(room, user);
    });

    const staffOnly = { id: "access", type: "restrictedRightsPropertyData", readTags: ["staff"], writeTags: [] };
    const meeting = { id: "call", type: "livekitRoomProperty", roomName: "Office" };
    const open = { ...wam, areas: [{ ...wam.areas[0], properties: [meeting] }] } as WAMFileFormat;
    const closed = { ...wam, areas: [{ ...wam.areas[0], properties: [meeting, staffOnly] }] } as WAMFileFormat;
    const visitor = { uuid: "visitor", canEdit: false, tags: [] };

    it("reads through the confirmed address again when settings change during recovery's look", async () => {
        const id = roomId + "-megaphone-confirmed";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const mine = { megaphone: { enabled: true, title: "mine" } };
        let answer!: (file: WAMFileFormat) => void;
        let confirmed = 0;
        // Another instance still serves the older copy at the ordinary address.
        const read = vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) => {
            if (!url.includes("_wamRetry")) return Promise.resolve(structuredClone(open));
            confirmed++;
            if (confirmed === 1) return Promise.resolve(structuredClone(closed));
            // The file read again does not hold the room's edit yet.
            if (confirmed > 2) return Promise.resolve(structuredClone(closed));
            return new Promise((resolve) => {
                answer = resolve;
            });
        });
        read.mockResolvedValueOnce(structuredClone(closed));
        const room = await socketManager.getOrCreateRoom(id);
        const user = await room.join(
            { write: vi.fn(), writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId: id, userUuid: "resident", positionMessage: { x: 32, y: 32 } })
        );
        const recovery = room.recoverWamIfMissing();
        await vi.waitFor(() => expect(confirmed).toBe(2));
        edit.mockImplementationOnce((_request, done) =>
            done(null, {
                id: "mine",
                editMapMessage: {
                    message: {
                        $case: "updateWAMSettingsMessage",
                        updateWAMSettingsMessage: {
                            message: {
                                $case: "updateMegaphoneSettingMessage",
                                updateMegaphoneSettingMessage: mine.megaphone,
                            },
                        },
                    },
                },
            })
        );
        room.forwardEditMapCommandMessage(user, { id: "mine", editMapMessage: undefined });
        await vi.waitFor(() => expect(room.wamSettings?.megaphone?.title).toBe("mine"));
        answer(structuredClone(closed));
        await recovery;

        expect(room.wamSettings?.megaphone?.title).toBe("mine");
        expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toHaveLength(1);
        socketManager.leaveRoom(room, user);
    });

    it("stays on the confirmed address after an upload notice until such a read succeeds", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const id = roomId + "-notice-confirmed";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        // The ordinary address keeps serving the copy from before the replacement.
        let confirmed = (): Promise<WAMFileFormat> => Promise.reject(new Error("503"));
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockImplementation((url) => (url.includes("_wamRetry") ? confirmed() : Promise.resolve(open)));
        const room = await socketManager.getOrCreateRoom(id);
        expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toEqual([]);

        roomManager.handleMapStorageUploadMapDetected({ request: { wamUrl: restored.wamUrl } } as Parameters<
            typeof roomManager.handleMapStorageUploadMapDetected
        >[0]);
        await vi.waitFor(() => expect(read.mock.calls.some(([url]) => url.includes("_wamRetry"))).toBe(true));
        confirmed = () => Promise.resolve(closed);
        await vi.waitFor(async () =>
            expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toHaveLength(1)
        );
    });

    it.each(["refuses", "never answers"])(
        "reads the rules again when map-storage %s the upload notice, and asks for a reload once they read",
        async (answer) => {
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            vi.spyOn(console, "error").mockImplementation(() => undefined);
            const id = roomId + "-notice-" + answer;
            vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
            let readable = false;
            vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) => {
                if (!url.includes("_wamRetry")) return Promise.resolve(open);
                return readable ? Promise.resolve(closed) : Promise.reject(new Error("503"));
            });
            const room = await socketManager.getOrCreateRoom(id);
            const asked = vi.spyOn(room, "sendRefreshRoomMessageToUsers");
            expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toEqual([]);

            if (answer === "refuses") notice.error = new Error("storage unavailable");
            else notice.silent = true;
            try {
                roomManager.handleMapStorageUploadMapDetected({ request: { wamUrl: restored.wamUrl } } as Parameters<
                    typeof roomManager.handleMapStorageUploadMapDetected
                >[0]);
                await vi.waitFor(async () =>
                    expect((await room.getAreaSpacePolicyFor(visitor)).areaSpacesUnknown).toBe(true)
                );
                // Nobody is told to reload a copy map-storage may not have replaced yet.
                expect(asked).not.toHaveBeenCalled();
                readable = true;
                await vi.waitFor(async () =>
                    expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toHaveLength(1)
                );
            } finally {
                notice.error = null;
                notice.silent = false;
            }
            expect(asked).toHaveBeenCalledOnce();
        }
    );

    it("asks for a reload once map-storage takes the notice, also for a file that is gone", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const id = roomId + "-notice-gone";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) =>
            url.includes("_wamRetry") ? Promise.reject(new Error("404")) : Promise.resolve(open)
        );
        const room = await socketManager.getOrCreateRoom(id);
        const asked = vi.spyOn(room, "sendRefreshRoomMessageToUsers");

        roomManager.handleMapStorageUploadMapDetected({ request: { wamUrl: restored.wamUrl } } as Parameters<
            typeof roomManager.handleMapStorageUploadMapDetected
        >[0]);
        await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
    });

    const announce = () =>
        roomManager.handleMapStorageUploadMapDetected({ request: { wamUrl: restored.wamUrl } } as Parameters<
            typeof roomManager.handleMapStorageUploadMapDetected
        >[0]);

    it("reads and reloads a room that opens before map-storage answers the upload notice", async () => {
        const id = roomId + "-notice-late";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        // The ordinary address still serves the copy from before the replacement.
        vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) =>
            Promise.resolve(url.includes("_wamRetry") ? closed : open)
        );
        notice.held = [];
        try {
            announce();
            const room = await socketManager.getOrCreateRoom(id);
            const asked = vi.spyOn(room, "sendRefreshRoomMessageToUsers");
            expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toEqual([]);
            notice.held.forEach((answer) => answer(null));
            await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
            expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toHaveLength(1);
        } finally {
            // eslint-disable-next-line require-atomic-updates
            notice.held = null;
        }
    });

    it("does not make a replaced room wait for another room that is slow to open, or fails to", async () => {
        const id = roomId + "-notice-among-others";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) =>
            Promise.resolve(url.includes("_wamRetry") ? closed : open)
        );
        const room = await socketManager.getOrCreateRoom(id);
        const asked = vi.spyOn(room, "sendRefreshRoomMessageToUsers");
        const broken = Promise.reject(new Error("broken map address"));
        broken.catch(() => undefined);
        socketManager.getWorlds().set("broken", broken);
        socketManager.getWorlds().set(
            "slow",
            new Promise<never>(() => {
                // Never opens.
            })
        );
        try {
            announce();
            await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
            expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toHaveLength(1);
        } finally {
            socketManager.getWorlds().delete("broken");
            socketManager.getWorlds().delete("slow");
        }
    });

    it.each(["a replacement is confirmed", "recovery ends"])(
        "sends the reload prompt after the join reply when %s while the reply is pending",
        async (when) => {
            vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
            vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(open);
            const room = await socketManager.getOrCreateRoom(roomId + "-joining-" + when.replaceAll(" ", "-"));
            const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
            const joining = await room.join(
                { write, writable: true } as unknown as UserSocket,
                JoinRoomMessage.fromPartial({ roomId, userUuid: "joining", positionMessage: { x: 32, y: 32 } })
            );
            const sent = () => write.mock.calls.map(([{ message }]) => message?.$case);

            if (when === "recovery ends") room.sendRefreshRoomMessageToUsers();
            else {
                const replacement = room.reloadReplacedWam();
                room.askOwedReload(replacement);
                // The later notice that map-storage has cleared its copy.
                room.askOwedReload(replacement);
            }
            expect(sent()).not.toContain("refreshRoomMessage");
            joining.write({ $case: "roomJoinedMessage", roomJoinedMessage: RoomJoinedMessage.fromPartial({}) });

            expect(sent().filter((sent) => sent === "refreshRoomMessage")).toHaveLength(1);
            expect(sent().indexOf("roomJoinedMessage")).toBeLessThan(sent().indexOf("refreshRoomMessage"));
        }
    );

    it("keeps a second replacement's reload owed when the first one is answered", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const id = roomId + "-notice-twice";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        // Gone, so only map-storage's answers can ask for the reload.
        vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) =>
            url.includes("_wamRetry") ? Promise.reject(new Error("404")) : Promise.resolve(open)
        );
        const room = await socketManager.getOrCreateRoom(id);
        const asked = vi.spyOn(room, "sendRefreshRoomMessageToUsers");
        const reloaded = vi.spyOn(room, "reloadReplacedWam");
        notice.held = [];
        try {
            announce();
            announce();
            // Both replacements have reached the room before either answer comes back, as over the network.
            await vi.waitFor(() => expect(reloaded).toHaveBeenCalledTimes(2));
            const [first, second] = notice.held;
            first(null);
            await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce());
            second(null);
            await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
        } finally {
            // eslint-disable-next-line require-atomic-updates
            notice.held = null;
        }
    });

    it("takes the settings of an upload that arrives while recovery looks for a later write", async () => {
        const id = roomId + "-upload-during-recovery";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        const uploaded: WAMFileFormat = { ...wam, settings: { megaphone: { enabled: true, title: "uploaded" } } };
        let answer!: (file: WAMFileFormat) => void;
        const read = vi
            .spyOn(mapFetcher, "fetchWamFile")
            .mockResolvedValueOnce(structuredClone(wam))
            .mockResolvedValueOnce(structuredClone(wam))
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            )
            .mockResolvedValue(uploaded);
        const room = await socketManager.getOrCreateRoom(id);
        const user = await room.join(
            { write: vi.fn(), writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId: id, userUuid: "resident", positionMessage: { x: 32, y: 32 } })
        );
        const recovery = room.recoverWamIfMissing();
        await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));

        const reload = room.reloadWamRules();
        answer(structuredClone(wam));
        await Promise.all([recovery, reload]);

        expect(room.wamSettings).toEqual(uploaded.settings);
        socketManager.leaveRoom(room, user);
    });

    it("refuses until a replaced file has been read, then applies its rules and settings", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const id = roomId + "-replaced-unread";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        const replaced: WAMFileFormat = { ...closed, settings: { megaphone: { enabled: true, title: "new" } } };
        let confirmed = (): Promise<WAMFileFormat> => Promise.reject(new Error("503"));
        vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) =>
            url.includes("_wamRetry") ? confirmed() : Promise.resolve(open)
        );
        const room = await socketManager.getOrCreateRoom(id);
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const user = await room.join(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId: id, userUuid: "visitor", positionMessage: { x: 32, y: 32 } })
        );
        expect((await room.getAreaSpacePolicyFor(visitor)).areaSpacesUnknown).toBe(false);

        const occupancy = vi.spyOn(room["areaOccupancy"], "setAreas");
        await room.reloadWamRules();
        // The rules read before the replacement are out of date, so nothing is claimed to be known.
        expect((await room.getAreaSpacePolicyFor(visitor)).areaSpacesUnknown).toBe(true);
        // Still asking long after the first tries.
        await vi.advanceTimersByTimeAsync(600_000);
        write.mockClear();
        confirmed = () => Promise.resolve(replaced);
        await vi.advanceTimersByTimeAsync(120_000);

        expect(write).toHaveBeenCalled();
        expect(room.wamSettings).toEqual(replaced.settings);
        expect((await room.getAreaSpacePolicyFor(visitor)).refusedAreaSpaces).toHaveLength(1);
        // "Max people" and locks are counted again from the file just read.
        expect(occupancy).toHaveBeenLastCalledWith(replaced.areas, expect.anything());
        socketManager.leaveRoom(room, user);
    });

    it("keeps reading a replaced file for an editor who is alone in the room", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const id = roomId + "-replaced-editor";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        const replaced: WAMFileFormat = { ...closed, settings: { megaphone: { enabled: true, title: "new" } } };
        let confirmed = (): Promise<WAMFileFormat> => Promise.reject(new Error("503"));
        vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) =>
            url.includes("_wamRetry") ? confirmed() : Promise.resolve(open)
        );
        const room = await socketManager.getOrCreateRoom(id);
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const user = await room.join(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({
                roomId: id,
                userUuid: "editor",
                canEdit: true,
                positionMessage: { x: 32, y: 32 },
            })
        );
        await room.reloadWamRules();
        write.mockClear();
        confirmed = () => Promise.resolve(replaced);
        await vi.advanceTimersByTimeAsync(10_000);

        expect(write).toHaveBeenCalled();
        expect(room.wamSettings).toEqual(replaced.settings);
        socketManager.leaveRoom(room, user);
    });

    it("tells the people here again once a replaced file has been confirmed, whoever asked for it", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const id = roomId + "-confirmed-late";
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        let confirmed = (): Promise<WAMFileFormat> => Promise.reject(new Error("503"));
        vi.spyOn(mapFetcher, "fetchWamFile").mockImplementation((url) =>
            url.includes("_wamRetry") ? confirmed() : Promise.resolve(open)
        );
        const room = await socketManager.getOrCreateRoom(id);
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const user = await room.join(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({ roomId: id, userUuid: "visitor", positionMessage: { x: 32, y: 32 } })
        );
        await room.reloadWamRules();
        write.mockClear();
        const version = room.areaPolicyVersion;
        confirmed = () => Promise.resolve(open);

        await room.getObjectSounds();

        expect(room.areaPolicyVersion).toBeGreaterThan(version);
        await vi.waitFor(() => expect(JSON.stringify(write.mock.calls)).toContain('"areaSpacesUnknown":false'));
        socketManager.leaveRoom(room, user);
    });

    it("does not cache a failed initial read when the WAM address is known", async () => {
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockRejectedValueOnce(new Error("503")).mockResolvedValue(wam);
        await expect(manager.getOrCreateRoom(roomId)).rejects.toThrow("503");
        expect(manager.getWorlds().has(roomId)).toBe(false);
        expect((await manager.getOrCreateRoom(roomId)).wamUrl).toBe(restored.wamUrl);
    });

    it("keeps a grouped standalone map usable when storage is not configured", async () => {
        vi.spyOn(EnvironmentVariable, "PUBLIC_MAP_STORAGE_URL", "get").mockReturnValue(undefined);
        vi.spyOn(EnvironmentVariable, "INTERNAL_MAP_STORAGE_URL", "get").mockReturnValue(undefined);
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const room = await manager.getOrCreateRoom(roomId);
        const policy = await room.getAreaSpacePolicyFor({ uuid: "visitor", tags: [], canEdit: false });
        expect(policy.areaSpacesUnknown).toBe(false);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(details).toHaveBeenCalledTimes(1);
    });

    it("leaves a room on an address map storage cannot hold open on its base map", async () => {
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const unsupported = "https://play.example.test/@/acme/old..name/lobby";
        const room = await manager.getOrCreateRoom(unsupported);
        const policy = await room.getAreaSpacePolicyFor({ uuid: "visitor", tags: [], canEdit: false });
        expect(policy.areaSpacesUnknown).toBe(false);
        expect(await manager.getOrCreateRoom(unsupported)).toBe(room);
        expect(details).toHaveBeenCalledTimes(1);
    });

    it("does not hold a lookup of a running room for slow storage, and still recovers it", async () => {
        vi.useFakeTimers();
        const manager = new SocketManager();
        let answer!: (details: typeof restored) => void;
        vi.spyOn(adminApi, "fetchMapDetails")
            .mockResolvedValueOnce(bare)
            .mockReturnValue(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        const found = vi.fn();
        const lookup = manager.getOrCreateRoom(roomId).then(found);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(found).toHaveBeenCalledWith(room);
        answer(restored);
        await lookup;
        await vi.advanceTimersByTimeAsync(0);
        expect(room.wamUrl).toBe(restored.wamUrl);
    });

    const plainVisitor = { uuid: "visitor", tags: [], canEdit: false };
    const storageAnswers = (status: number, headers: Record<string, string> = {}) => {
        vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(new Response("pong", { status: 200 })));
        const response = { status, headers } as unknown as AxiosResponse;
        return vi
            .spyOn(mapFetcher, "fetchFile")
            .mockRejectedValue(new AxiosError("no file", undefined, undefined, undefined, response));
    };

    it("opens a plain map's meeting areas once map-storage holds no WAM and Orbit still gives none", async () => {
        vi.useFakeTimers();
        const file = storageAnswers(404);
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const room = await manager.getOrCreateRoom(roomId);
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(true);
        await manager.getOrCreateRoom(roomId);
        expect(file).toHaveBeenCalledWith(
            "https://maps.example.test/play.example.test/acme/main/lobby/map.wam",
            true,
            true,
            "http://storage:3000",
            "/files"
        );
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(false);
        await manager.getOrCreateRoom(roomId);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(details).toHaveBeenCalledTimes(3);
    });

    it("asks for the file of a room with a plus in its name under that name", async () => {
        const file = storageAnswers(404);
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const manager = new SocketManager();
        await manager.getOrCreateRoom(`${roomId}+west`);
        await manager.getOrCreateRoom(`${roomId}+west`);
        await vi.waitFor(() => expect(file).toHaveBeenCalled());
        expect(file.mock.calls[0][0]).toBe(
            "https://maps.example.test/play.example.test/acme/main/lobby%2Bwest/map.wam"
        );
    });

    it("keeps looking for a WAM in an occupied plain room, and applies it once there is one", async () => {
        vi.useFakeTimers();
        storageAnswers(404);
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const { room, user } = await socketManager.handleJoinRoom(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({
                roomId: roomId + "-plain",
                userUuid: "resident",
                positionMessage: { x: 32, y: 32 },
            })
        );
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(false);
        const asked = details.mock.calls.length;

        // A lookup does not wait for the next look.
        expect(room.recoverWamIfMissing()).toBeUndefined();
        await vi.advanceTimersByTimeAsync(125_000);
        expect(details.mock.calls.length).toBeGreaterThan(asked);
        expect(room.wamUrl).toBeUndefined();

        details.mockResolvedValue(restored);
        await vi.advanceTimersByTimeAsync(125_000);
        expect(room.wamUrl).toBe(restored.wamUrl);
        socketManager.leaveRoom(room, user);
    });

    it("closes a plain room as soon as Orbit names a WAM, even one that cannot be read yet", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        storageAnswers(404);
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
        const file = vi.spyOn(mapFetcher, "fetchWamFile").mockRejectedValue(new Error("not readable yet"));
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const { room, user } = await socketManager.handleJoinRoom(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({
                roomId: roomId + "-unread",
                userUuid: "resident",
                positionMessage: { x: 32, y: 32 },
            })
        );
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(false);

        details.mockResolvedValue(restored);
        write.mockClear();
        await vi.advanceTimersByTimeAsync(125_000);
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(true);
        expect(JSON.stringify(write.mock.calls)).toContain('"areaSpacesUnknown":true');

        file.mockResolvedValue(wam);
        await vi.advanceTimersByTimeAsync(125_000);
        expect(room.wamUrl).toBe(restored.wamUrl);
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(false);
        socketManager.leaveRoom(room, user);
    });

    it("closes a plain room before the file Orbit names has been read", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        storageAnswers(404);
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        vi.spyOn(mapFetcher, "fetchMap").mockResolvedValue(tmj);
        // The read never answers.
        vi.spyOn(mapFetcher, "fetchWamFile").mockReturnValue(
            new Promise(() => {
                // Left unanswered.
            })
        );
        const write = vi.fn<(message: ServerToClientMessage) => boolean>(() => true);
        const { room, user } = await socketManager.handleJoinRoom(
            { write, writable: true } as unknown as UserSocket,
            JoinRoomMessage.fromPartial({
                roomId: roomId + "-unanswered",
                userUuid: "resident",
                positionMessage: { x: 32, y: 32 },
            })
        );
        await vi.advanceTimersByTimeAsync(10_000);
        write.mockClear();

        details.mockResolvedValue(restored);
        await vi.advanceTimersByTimeAsync(125_000);

        expect(JSON.stringify(write.mock.calls)).toContain('"areaSpacesUnknown":true');
        socketManager.leaveRoom(room, user);
    });

    it("keeps areas closed while map-storage answers its ping but cannot read the room's file", async () => {
        storageAnswers(500);
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(true);

        // The store is back: the next visit restores the room's WAM and its rules.
        details.mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        await manager.getOrCreateRoom(roomId);
        expect(room.wamUrl).toBe(restored.wamUrl);
    });

    it("keeps areas closed when map-storage only infers the absence from a refusal", async () => {
        storageAnswers(404, { "x-absence-inferred": "1" });
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(true);
    });

    it("keeps areas closed while map-storage still has the room's file", async () => {
        storageAnswers(404).mockResolvedValue({ status: 200, data: wam } as AxiosResponse);
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue(bare);
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);
        expect((await room.getAreaSpacePolicyFor(plainVisitor)).areaSpacesUnknown).toBe(true);
    });

    it("recovers the WAM Orbit gives when asked again, once map-storage answers", async () => {
        storageAnswers(404);
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails")
            .mockResolvedValueOnce(bare)
            .mockResolvedValueOnce(bare)
            .mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile").mockResolvedValue(wam);
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);
        expect(room.wamUrl).toBe(restored.wamUrl);
    });

    it("takes the map of a WAM saved just after recovery confirmed the file", async () => {
        const manager = new SocketManager();
        vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValueOnce(bare).mockResolvedValue(restored);
        vi.spyOn(mapFetcher, "fetchWamFile")
            .mockResolvedValueOnce(wam)
            .mockResolvedValueOnce(wam)
            .mockResolvedValue({ ...wam, mapUrl: "./moved.tmj" });
        const room = await manager.getOrCreateRoom(roomId);
        await manager.getOrCreateRoom(roomId);
        expect(room.mapUrl).toBe(new URL("./moved.tmj", restored.wamUrl).toString());
    });

    it("leaves a bare start or sign-in map alone", async () => {
        const manager = new SocketManager();
        const details = vi.spyOn(adminApi, "fetchMapDetails").mockResolvedValue({ ...bare, group: null });
        const room = await manager.getOrCreateRoom(roomId);
        const policy = await room.getAreaSpacePolicyFor({ uuid: "visitor", tags: [], canEdit: false });
        expect(policy.areaSpacesUnknown).toBe(false);
        expect(await manager.getOrCreateRoom(roomId)).toBe(room);
        expect(details).toHaveBeenCalledTimes(1);
    });
});
