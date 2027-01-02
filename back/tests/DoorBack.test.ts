import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { doorOf, type AreaData, type WAMFileFormat } from "@workadventure/map-editor";
import { DoorBackAction, type DoorBackMessage, type EditMapCommandMessage } from "@workadventure/messages";
import type { ITiledMap } from "@workadventure/tiled-map-type-guard";
import { mapFetcher } from "@workadventure/map-editor/src/MapFetcher";
import { GameRoom } from "../src/Model/GameRoom";
import { handleDoorBack } from "../src/Services/DoorBack";
import { blockedByObjects } from "../src/Services/DoorBackObjects";
import { doorBackArea, startPoint } from "../src/Services/DoorBackPlacement";

// map-storage saves every edit it is sent
const sent: EditMapCommandMessage[] = [];
vi.mock("../src/Services/MapStorageClient", () => ({
    getMapStorageClient: () => ({
        handleEditMapCommandWithKeyMessage: (
            request: { editMapCommandMessage: EditMapCommandMessage },
            callback: (err: Error | null, answer: EditMapCommandMessage) => void
        ) => {
            sent.push(request.editMapCommandMessage);
            callback(null, request.editMapCommandMessage);
        },
    }),
}));

const ROOM = "https://play.example.test/@/acme/office/cafe";
const HERE = "/@/acme/office/lobby";

/** A 20x20 floor with its start in the middle of row 15; `walls` are tiles nobody can walk on. */
function map(walls: number[] = []): ITiledMap {
    const floor = Array.from({ length: 400 }, (_, i) => (walls.includes(i) ? 2 : 1));
    const start = Array.from({ length: 400 }, (_, i) => (i === 15 * 20 + 10 ? 1 : 0));
    return {
        type: "map",
        width: 20,
        height: 20,
        tilewidth: 32,
        tileheight: 32,
        tilesets: [{ firstgid: 1, tiles: [{ id: 1, properties: [{ name: "collides", type: "bool", value: true }] }] }],
        layers: [
            { id: 1, name: "floor", type: "tilelayer", width: 20, height: 20, data: floor },
            { id: 2, name: "start", type: "tilelayer", width: 20, height: 20, data: start },
        ],
    } as unknown as ITiledMap;
}

const handMade: AreaData = {
    id: "hand",
    name: "Old door",
    x: 0,
    y: 0,
    width: 64,
    height: 32,
    visible: true,
    properties: [{ id: "e", type: "exit", url: HERE, areaName: "", door: { style: "wood" } }],
};

let areas: AreaData[];

const message = (action: DoorBackAction, extra: Partial<DoorBackMessage> = {}): DoorBackMessage => ({
    query: { roomUrl: ROOM, action, style: "butterfly", size: "m", color: "#22d3ee", image: "", label: "Lobby" },
    fromPath: HERE,
    userTags: ["editor"],
    userCanEdit: true,
    userUUID: "u1",
    userName: "Sara",
    ...extra,
});

const noRoomOpen = () => Promise.resolve(undefined);

/** Where a wooden door stands on the open floor. */
function spot() {
    const box = doorBackArea({ style: "wood" }, [], map());
    if (!box) throw new Error("no spot on an open floor");
    return box;
}

/** Every tile is a wall except the one people arrive on. */
const walledIn = Array.from({ length: 400 }, (_, i) => i).filter((i) => i !== 15 * 20 + 10);

beforeEach(() => {
    sent.length = 0;
    areas = [];
    vi.spyOn(GameRoom, "readSavedMap").mockImplementation(() =>
        Promise.resolve({
            wamUrl: "https://maps.example.test/acme/office/cafe/map.wam",
            wam: { version: "1.0.0", mapUrl: "map.tmj", areas, entities: {} } as unknown as WAMFileFormat,
            map: map(),
        })
    );
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("where a door back stands", () => {
    it("stands above where people arrive, without them arriving inside it", () => {
        const start = startPoint([], map());
        const box = spot();
        expect(box.y + box.height).toBeLessThan(start.y);
        expect(box.x + box.width / 2).toBeCloseTo(start.x, 0);
    });

    it("moves aside when there is a wall or another door there", () => {
        const first = spot();
        const wall = [Math.floor(first.y / 32) * 20 + Math.floor((first.x + first.width / 2) / 32)];
        expect(doorBackArea({ style: "wood" }, [], map(wall))).not.toEqual(first);
        expect(doorBackArea({ style: "wood" }, [{ ...handMade, ...first }], map())).not.toEqual(first);
    });

    it("moves aside when the floor in front of it is blocked", () => {
        const first = spot();
        const below = Math.floor((first.y + first.height) / 32) * 20 + Math.floor((first.x + first.width / 2) / 32);
        expect(doorBackArea({ style: "wood" }, [], map([below]))).not.toEqual(first);
    });

    it("offers nowhere when no spot is free, or the room is too small", () => {
        expect(doorBackArea({ style: "wood" }, [], map(walledIn))).toBeUndefined();
        const tiny = {
            ...map(),
            width: 3,
            height: 3,
            layers: [{ id: 1, name: "floor", type: "tilelayer", width: 3, height: 3, data: Array(9).fill(1) }],
        } as unknown as ITiledMap;
        expect(doorBackArea({ style: "wood" }, [], tiny)).toBeUndefined();
    });
});

describe("a door back", () => {
    it("changes nothing for someone who may not edit the other room", async () => {
        const answer = await handleDoorBack(message(DoorBackAction.DOOR_BACK_ADD, { userCanEdit: false }), noRoomOpen);
        expect(answer).toEqual({ allowed: false, present: false, removable: false });
        expect(sent).toHaveLength(0);
    });

    it("says what is there without changing it", async () => {
        areas = [handMade];
        const answer = await handleDoorBack(message(DoorBackAction.DOOR_BACK_CHECK), noRoomOpen);
        expect(answer).toEqual({ allowed: true, present: true, removable: false });
        expect(sent).toHaveLength(0);
    });

    it("adds one door leading back here", async () => {
        const answer = await handleDoorBack(message(DoorBackAction.DOOR_BACK_ADD), noRoomOpen);
        expect(answer).toEqual({ allowed: true, present: true, removable: true });
        expect(sent).toHaveLength(1);
        const created = sent[0].editMapMessage?.message;
        expect(created?.$case).toBe("createAreaMessage");
        if (created?.$case !== "createAreaMessage") return;
        const area = created.createAreaMessage as unknown as AreaData;
        expect(doorOf(area)).toMatchObject({ url: HERE, door: { style: "butterfly", back: true, label: "Lobby" } });
    });

    it("adds no second door where one already leads back", async () => {
        areas = [handMade];
        await handleDoorBack(message(DoorBackAction.DOOR_BACK_ADD), noRoomOpen);
        expect(sent).toHaveLength(0);
    });

    it("takes away only the door it added, never one somebody placed", async () => {
        const added: AreaData = {
            ...handMade,
            id: "added",
            properties: [{ id: "e2", type: "exit", url: HERE, areaName: "", door: { style: "butterfly", back: true } }],
        };
        areas = [handMade, added];
        const answer = await handleDoorBack(message(DoorBackAction.DOOR_BACK_REMOVE), noRoomOpen);
        expect(answer).toEqual({ allowed: true, present: true, removable: false });
        expect(sent.map((edit) => edit.editMapMessage?.message)).toEqual([
            { $case: "deleteAreaMessage", deleteAreaMessage: { id: "added" } },
        ]);
    });

    it("changes nothing when there is nowhere free to stand it", async () => {
        vi.spyOn(GameRoom, "readSavedMap").mockResolvedValue({
            wamUrl: "https://maps.example.test/acme/office/cafe/map.wam",
            wam: { version: "1.0.0", mapUrl: "map.tmj", areas, entities: {} } as unknown as WAMFileFormat,
            map: map(walledIn),
        });
        const answer = await handleDoorBack(message(DoorBackAction.DOOR_BACK_ADD), noRoomOpen);
        expect(answer).toEqual({ allowed: true, present: false, removable: false });
        expect(sent).toHaveLength(0);
    });

    it("adds only one door when two people ask at the same moment", async () => {
        // Each read shows what map-storage has been sent so far.
        vi.spyOn(GameRoom, "readSavedMap").mockImplementation(async () => {
            const saved = sent.flatMap((edit) => {
                const edited = edit.editMapMessage?.message;
                return edited?.$case === "createAreaMessage" ? [edited.createAreaMessage as unknown as AreaData] : [];
            });
            await new Promise((resolve) => {
                setTimeout(resolve, 5);
            });
            return {
                wamUrl: "https://maps.example.test/acme/office/cafe/map.wam",
                wam: { version: "1.0.0", mapUrl: "map.tmj", areas: saved, entities: {} } as unknown as WAMFileFormat,
                map: map(),
            };
        });
        const answers = await Promise.all([
            handleDoorBack(message(DoorBackAction.DOOR_BACK_ADD), noRoomOpen),
            handleDoorBack(message(DoorBackAction.DOOR_BACK_ADD, { userUUID: "u2" }), noRoomOpen),
        ]);
        expect(answers.map((answer) => answer.present)).toEqual([true, true]);
        expect(sent).toHaveLength(1);
    });
});

describe("a door back and placed objects", () => {
    const LIST = "https://play.example.test/collections/furniture.json";
    const wamUrl = "https://maps.example.test/acme/office/cafe/map.wam";

    /** A desk two tiles wide and one deep, placed with its corner at x, y. */
    const room = (...places: { x: number; y: number }[]) =>
        ({
            version: "2.0.0",
            mapUrl: "map.tmj",
            areas,
            entities: Object.fromEntries(
                places.map((place, i) => [`desk${i}`, { ...place, prefabRef: { collectionName: "f", id: "desk" } }])
            ),
            entityCollections: [{ url: LIST, type: "file" }],
        } as unknown as WAMFileFormat);

    function lists(read: "reads" | "fails") {
        return vi.spyOn(mapFetcher, "fetchFile").mockImplementation((url: string) => {
            if (url !== LIST || read === "fails") return Promise.reject(new Error("unreachable"));
            const desk = {
                id: "desk",
                name: "Desk",
                tags: [],
                imagePath: "desk.png",
                direction: "Down",
                color: "",
                collisionGrid: [[1, 1]],
            };
            return Promise.resolve({
                data: { collectionName: "f", tags: [], version: "1.0", collection: [desk] },
            } as unknown as Awaited<ReturnType<typeof mapFetcher.fetchFile>>);
        });
    }

    const blocked = async (wam: WAMFileFormat) => (await blockedByObjects(ROOM, wamUrl, wam, map())) ?? [];
    const under = (box: { x: number; y: number }) => ({ x: box.x, y: box.y });

    it("moves aside from an object on the spot, or in front of it", async () => {
        lists("reads");
        const first = spot();
        const places = [under(first), { x: first.x, y: first.y + first.height }];
        for (const objects of await Promise.all(places.map((place) => blocked(room(place))))) {
            expect(objects).toHaveLength(2);
            const next = doorBackArea({ style: "wood" }, [], map(), objects);
            expect(next).toBeDefined();
            expect(next).not.toEqual(first);
        }
    });

    it("saves nothing when objects stand on every spot", async () => {
        lists("reads");
        // Desks over the whole floor, all but the tile people arrive on.
        const places = Array.from({ length: 200 }, (_, i) => ({ x: (i % 10) * 64, y: Math.floor(i / 10) * 32 })).filter(
            (place) => !(place.x === 320 && place.y === 480)
        );
        vi.spyOn(GameRoom, "readSavedMap").mockResolvedValue({ wamUrl, wam: room(...places), map: map() });
        const answer = await handleDoorBack(message(DoorBackAction.DOOR_BACK_ADD), noRoomOpen);
        expect(answer).toEqual({ allowed: true, present: false, removable: false });
        expect(sent).toHaveLength(0);
    });

    it("saves no door it cannot check, when an object's list cannot be read", async () => {
        lists("fails");
        vi.spyOn(GameRoom, "readSavedMap").mockResolvedValue({ wamUrl, wam: room({ x: 0, y: 0 }), map: map() });
        const answer = await handleDoorBack(message(DoorBackAction.DOOR_BACK_ADD), noRoomOpen);
        expect(answer.present).toBe(false);
        expect(sent).toHaveLength(0);
    });

    it("reads no list for a room with no objects", async () => {
        const fetched = lists("fails");
        expect(await blockedByObjects(ROOM, wamUrl, room(), map())).toEqual([]);
        expect(fetched).not.toHaveBeenCalled();
    });
});
