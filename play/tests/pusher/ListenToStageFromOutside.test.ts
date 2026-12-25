import type { PrivateEventFrontToPusher, PublicEventFrontToPusher } from "@workadventure/messages";
import { FilterType, SpaceUser } from "@workadventure/messages";
import { areaSpaceName } from "@workadventure/shared-utils/src/Space/areaSpaceName";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";
import { EventProcessor } from "../../src/pusher/models/EventProcessor";
import type { SpaceConnection, SpaceConnectionInterface } from "../../src/pusher/models/SpaceConnection";
import type { SpaceToBackForwarder } from "../../src/pusher/models/SpaceToBackForwarder";
import { Space } from "../../src/pusher/models/Space";
import type { Socket } from "../../src/pusher/services/SocketManager";
import { SocketManager } from "../../src/pusher/services/SocketManager";

// The pusher's environment is checked when SocketManager is imported
vi.hoisted(() => {
    process.env.SECRET_KEY ??= "test-secret";
    process.env.API_URL ??= "localhost:50051";
    process.env.MAP_STORAGE_API_TOKEN ??= "test-token";
    process.env.UPLOADER_URL ??= "http://uploader.example.com";
    process.env.ICON_URL ??= "http://icon.example.com";
});
vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));

const STAGE = areaSpaceName("Keynote", "http://play.example.com/@/team/world/room");
const SERVER_NAME = `world.${STAGE}`;

/** A stage with someone in its audience and someone who only looks into the room. */
function stage() {
    const forwardMessageToSpaceBack = vi.fn();
    const updateMetadata = vi.fn();
    const space = new Space(
        SERVER_NAME,
        STAGE,
        new EventProcessor(),
        FilterType.LIVE_STREAMING_USERS,
        vi.fn(),
        mock<SpaceConnectionInterface>({ getSpaceStreamToBackPromise: vi.fn(), removeSpace: vi.fn() }),
        "world",
        [],
        () => ({ forwardMessageToSpaceBack, updateMetadata } as unknown as SpaceToBackForwarder)
    );
    const manager = new SocketManager(mock<SpaceConnection>());
    (manager as unknown as { spaces: Map<string, unknown> }).spaces.set(SERVER_NAME, space);

    const person = (id: string, lookingIn?: true) => {
        const emitInBatch = vi.fn();
        const data = {
            disconnecting: false,
            userId: 1,
            spaceUserId: id,
            userUuid: id,
            tags: [],
            spaces: new Set([SERVER_NAME]),
            joinSpacesPromise: new Map(),
            megaphoneChannels: new Map(),
            lookingIn,
            emitInBatch,
        };
        const socket = { getUserData: () => data } as unknown as Socket;
        const user = { ...SpaceUser.fromPartial({ spaceUserId: id, uuid: id, name: id }), lowercaseName: id };
        space._localConnectedUser.set(id, socket);
        space._localConnectedUserWithSpaceUser.set(socket, user);
        return { socket, data, user, emitInBatch };
    };
    return {
        space,
        manager,
        forwardMessageToSpaceBack,
        updateMetadata,
        seated: person("seated"),
        looker: person("looker", true),
    };
}

const says = (spaceName: string) =>
    ({
        spaceName,
        spaceEvent: {
            event: {
                $case: "spaceMessage",
                spaceMessage: {
                    message: "Hi",
                    characterTextures: [],
                    galleryUrls: [],
                    fileNames: [],
                    voiceWaveform: [],
                },
            },
        },
    } as unknown as PublicEventFrontToPusher);
const sends = ($case: string) =>
    ({
        spaceName: SERVER_NAME,
        receiverUserId: "speaker",
        spaceEvent: { event: { $case, [$case]: {} } },
    } as unknown as PrivateEventFrontToPusher);

describe("someone who only looks into the room, listening to its stage", () => {
    let here: ReturnType<typeof stage>;
    beforeEach(() => {
        here = stage();
    });

    it("gets none of its chat, which the audience does", () => {
        here.space.dispatcher.handleMessage({
            message: { $case: "publicEvent", publicEvent: { ...says(SERVER_NAME), senderUserId: "speaker" } },
        });
        expect(here.seated.emitInBatch).toHaveBeenCalledOnce();
        expect(here.looker.emitInBatch).not.toHaveBeenCalled();
    });

    it("gets the chat from the moment they walk in", () => {
        here.looker.data.lookingIn = undefined;
        here.space.dispatcher.handleMessage({
            message: { $case: "publicEvent", publicEvent: { ...says(SERVER_NAME), senderUserId: "speaker" } },
        });
        expect(here.looker.emitInBatch).toHaveBeenCalledOnce();
    });

    it("says nothing in its chat, and changes nothing about it", async () => {
        await here.manager.handlePublicEvent(here.looker.socket, says(SERVER_NAME));
        here.manager.handleUpdateSpaceMetadata(here.looker.socket, SERVER_NAME, { isRecording: true });
        expect(here.forwardMessageToSpaceBack).not.toHaveBeenCalled();
        expect(here.updateMetadata).not.toHaveBeenCalled();

        await here.manager.handlePublicEvent(here.seated.socket, says(SERVER_NAME));
        expect(here.forwardMessageToSpaceBack).toHaveBeenCalledOnce();
    });

    it("sends the speakers what receiving their picture and sound takes, and nothing else", async () => {
        for (const event of ["inviteToSpeak", "muteAudio", "kickOffUser", "moveToAudience"]) {
            // eslint-disable-next-line no-await-in-loop
            await here.manager.handlePrivateEvent(here.looker.socket, sends(event));
        }
        expect(here.forwardMessageToSpaceBack).not.toHaveBeenCalled();
        await here.manager.handlePrivateEvent(here.looker.socket, sends("webRtcSignal"));
        expect(here.forwardMessageToSpaceBack).toHaveBeenCalledOnce();
    });

    it("cannot go live, raise a hand or show a camera there", () => {
        const change = (who: typeof here.looker) =>
            here.space.applyAndGetUpdatedFieldsForUserFromUpdateSpaceUserMessage(who.socket, {
                spaceName: SERVER_NAME,
                user: SpaceUser.fromPartial({
                    spaceUserId: who.user.spaceUserId,
                    megaphoneState: true,
                    handRaisedAt: 1,
                    cameraState: true,
                }),
                updateMask: ["megaphoneState", "handRaisedAt", "cameraState"],
            });
        expect(change(here.looker)).toBeNull();
        expect(here.looker.user).toMatchObject({ megaphoneState: false, cameraState: false });
        expect(change(here.seated)?.changedFields).toEqual(["megaphoneState", "handRaisedAt", "cameraState"]);
    });
});
