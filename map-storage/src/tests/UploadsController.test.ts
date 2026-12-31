import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditMapCommandMessage, EditMapCommandWithKeyMessage } from "@workadventure/messages";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
    process.env.AUTHENTICATION_TOKEN = "test";
});

type Handle = (
    call: { request: EditMapCommandWithKeyMessage },
    callback: (error: null, answer: EditMapCommandMessage | undefined) => void
) => void;
const { handle, tell } = vi.hoisted(() => ({
    handle: vi.fn<Handle>(),
    tell: vi.fn<(rooms: string[], command: EditMapCommandMessage) => Promise<void>>(),
}));
vi.mock("../MapStorageServer", () => ({
    mapStorageServer: { handleEditMapCommandWithKeyMessage: handle },
    extractUniverseWorldPath: () => "u/w",
    wamUrlInWorld: (_url: URL, world: string, path: string) => `https://storage.test/host/${world}/${path}`,
}));
vi.mock("../MapsManager", () => ({ mapsManager: {} }));
vi.mock("../Services/UploadDeletionNotifier", () => ({ uploadDeletionNotifier: { tell } }));
vi.mock("../Services/CustomEntityCollectionService", () => ({
    CustomEntityCollectionService: class {
        getUploadPictures() {
            return Promise.resolve([{ id: "shelf" }, { id: "shelf-left" }]);
        }
    },
}));
vi.mock("../Services/CustomEntityCopies", () => ({
    listWorldMapKeys: () =>
        Promise.resolve({
            mapKeys: new Map([
                ["host/u/w/lobby/map.wam", "lobby/map.wam"],
                ["host/u/w/lounge/map.wam", "lounge/map.wam"],
            ]),
        }),
}));
vi.mock("../Services/PathMapper", () => ({
    mapPathUsingDomainWithPrefix: (path: string) => path.slice(1),
}));

import { changeUpload } from "../Upload/UploadsController";

const mapUrl = "https://storage.test/host/u/w/lobby/map.wam";
const user = { uuid: "omar", name: "Omar", tags: [], canEdit: false };
const sent = () => handle.mock.calls.map((call) => call[0].request);
const sentMessage = (index: number) => sent()[index].editMapCommandMessage?.editMapMessage?.message;

describe("changing an upload from outside the game", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        tell.mockResolvedValue(undefined);
        handle.mockImplementation((call, callback) => callback(null, call.request.editMapCommandMessage));
    });

    it("asks the map editor as that person, and tells the room it named", async () => {
        expect(await changeUpload({ mapUrl, user, change: { type: "delete", id: "shelf" } })).toBeUndefined();

        expect(sent()[0]).toMatchObject({ mapKey: mapUrl, userUUID: "omar", userCanEdit: false, userName: "Omar" });
        expect(sentMessage(0)).toMatchObject({
            $case: "deleteCustomEntityMessage",
            deleteCustomEntityMessage: { id: "shelf", wholeUpload: true },
        });
        expect(tell).toHaveBeenCalledWith([mapUrl], expect.anything());
    });

    it("renames every picture of the upload, in every room", async () => {
        await changeUpload({
            mapUrl,
            user,
            change: { type: "modify", id: "shelf", name: "Shelf", tags: ["Furniture"], depthOffset: 0 },
        });

        expect(sent()).toHaveLength(2);
        expect(tell).toHaveBeenCalledTimes(2);
        expect(tell.mock.calls[0][0]).toEqual([mapUrl, "https://storage.test/host/u/w/lounge/map.wam"]);
    });

    it("sends a new picture under a new name, and needs the picture", async () => {
        const change = { type: "replace" as const, id: "shelf", fileName: "new.png" };
        expect(await changeUpload({ mapUrl, user, change })).toBe("There is no picture");

        await changeUpload({ mapUrl, user, change }, new Uint8Array([1]));
        const message = sentMessage(0);
        expect(
            message?.$case === "replaceCustomEntityPictureMessage" &&
                message.replaceCustomEntityPictureMessage.imagePath
        ).toMatch(/^[0-9a-f-]{36}-new\.png$/);
    });

    it("gives back the editor's refusal and tells no room", async () => {
        handle.mockImplementation((_call, callback) =>
            callback(null, {
                id: "x",
                editMapMessage: {
                    message: {
                        $case: "errorCommandMessage",
                        errorCommandMessage: { reason: "User omar is not allowed to delete the object shelf" },
                    },
                },
            })
        );
        expect(await changeUpload({ mapUrl, user, change: { type: "delete", id: "shelf" } })).toContain("not allowed");
        expect(tell).not.toHaveBeenCalled();
    });
});
