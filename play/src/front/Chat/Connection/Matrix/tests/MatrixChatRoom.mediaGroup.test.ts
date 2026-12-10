import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { SearchableArrayStore } from "@workadventure/store-utils";

vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        MATRIX_DOMAIN: "domain",
    };
});
vi.mock("../../../Stores/ChatStore.ts", async () => {
    const { writable } = await import("svelte/store");
    return {
        selectedRoomStore: writable(undefined),
        botsChatIds: writable<string[]>([]),
        isAChatRoomIsVisible: () => true,
        navChat: writable("chat"),
        selectedChatMessageToReply: writable(null),
    };
});
vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string | undefined) => ({
        url: Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
vi.mock("../MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { MatrixChatRoom } from "../MatrixChatRoom";
import type { MatrixChatMessage } from "../MatrixChatMessage";
import { MEDIA_GROUP_QUIET_MS, MediaGroupAssembler } from "../MatrixMediaGroupAssembler";
import { SEND_GROUP_KEY, SEND_TOTAL_KEY } from "../MatrixMediaGroup";

const ME = "@me:matrix.test";
const FRIEND = "@friend:matrix.test";

const matrixRoom = {
    roomId: "!dm:matrix.test",
    client: {
        getUserId: () => ME,
        getSafeUserId: () => ME,
        getUser: () => null,
        redactEvent: () => Promise.resolve({}),
    },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

function fileEvent(place: number, total: number, options: { group?: string; sender?: string; name?: string } = {}) {
    const name = options.name ?? `shot-${place + 1}.png`;
    const group = options.group ?? "send-1";
    const content = {
        msgtype: "m.image",
        body: name,
        info: { mimetype: "image/png" },
        url: `mxc://matrix.test/${name}`,
        [SEND_GROUP_KEY]: group,
        [SEND_TOTAL_KEY]: total,
    };
    return {
        getId: () => `$${group}-${place}`,
        getDate: () => new Date(0),
        localTimestamp: 5,
        getSender: () => options.sender ?? FRIEND,
        getContent: () => content,
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
}

function roomHolding() {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    const notifyNewMessage = vi.fn();
    Object.assign(room, {
        matrixRoom,
        type: "direct",
        messages: new SearchableArrayStore<string, MatrixChatMessage>((item) => item.id),
        members: writable([]),
        areNotificationsMuted: writable(false),
        mediaGroups: new MediaGroupAssembler((lead, isFresh) => room["showLiveMessage"](lead, isFresh)),
        noteBubbles: new Map(),
        noteTranscripts: new Map(),
        inMemoryEventsContent: new Map(),
        notifyNewMessage,
    });
    return { room, notifyNewMessage };
}

describe("files sent together, arriving in a chat one by one", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("show as ONE message in the list, once the last file has come, and are told about once", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        // Nothing yet: the send is not whole
        expect(get(room.messages)).toHaveLength(0);
        room["handleNewMessage"](fileEvent(2, 3));

        const list = get(room.messages);
        expect(list).toHaveLength(1);
        expect(list[0].type).toBe("gallery");
        expect(list[0].galleryMessages).toHaveLength(3);
        expect(notifyNewMessage).toHaveBeenCalledTimes(1);
        expect(notifyNewMessage).toHaveBeenCalledWith(list[0]);
    });

    it("show with what arrived when the rest never comes, after the short wait, told about once", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        const list = get(room.messages);
        expect(list).toHaveLength(1);
        expect(list[0].galleryMessages).toHaveLength(2);
        expect(notifyNewMessage).toHaveBeenCalledTimes(1);
    });

    it("never tell about my own files", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 2, { sender: ME }));
        room["handleNewMessage"](fileEvent(1, 2, { sender: ME }));

        expect(get(room.messages)).toHaveLength(1);
        expect(notifyNewMessage).not.toHaveBeenCalled();
    });

    it("ignore a file that comes again after it was put inside the gallery (the list built again after a gap)", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 2));
        room["handleNewMessage"](fileEvent(1, 2));

        room["handleNewMessage"](fileEvent(1, 2));
        room["handleNewMessage"](fileEvent(0, 2));

        expect(get(room.messages)).toHaveLength(1);
        expect(get(room.messages)[0].galleryMessages).toHaveLength(2);
    });

    it("put a file that comes after the gallery was shown inside it, never next to it", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        room["handleNewMessage"](fileEvent(2, 3));

        expect(get(room.messages)).toHaveLength(1);
        expect(get(room.messages)[0].galleryMessages).toHaveLength(3);
    });

    it("leave a single file, and every other message, as they are", () => {
        const { room } = roomHolding();
        const alone = fileEvent(0, 2, { group: "" });
        // No send name: an ordinary picture
        (alone.getOriginalContent())[SEND_GROUP_KEY] = undefined;

        room["handleNewMessage"](alone);

        expect(get(room.messages)).toHaveLength(1);
        expect(get(room.messages)[0].type).toBe("image");
    });
});

describe("deleting files that were sent together", () => {
    function galleryOfThree() {
        const holder = roomHolding();
        [0, 1, 2].forEach((place) => holder.room["handleNewMessage"](fileEvent(place, 3)));
        return holder.room;
    }

    it("marks the whole gallery deleted when its first file is deleted", () => {
        const room = galleryOfThree();
        const lead = get(room.messages)[0];

        room["handleMessageDeletion"](lead.id);

        expect(get(lead.isDeleted)).toBe(true);
    });

    it("takes a later file out of the gallery when only that file is deleted, and leaves the rest", () => {
        const room = galleryOfThree();
        const lead = get(room.messages)[0];
        const later = lead.galleryMessages?.[1];

        room["handleMessageDeletion"]("$send-1-1");

        expect(later).toBeDefined();
        expect(get(later?.isDeleted ?? writable(false))).toBe(true);
        expect(lead.galleryMessages?.map((file) => file.id)).toEqual(["$send-1-0", "$send-1-2"]);
        expect(get(lead.isDeleted)).toBe(false);
    });

    it("lets go of the held files when the chat is closed", () => {
        const { room } = roomHolding();
        const dispose = vi.spyOn(room["mediaGroups"], "dispose");
        room["handleNewMessage"](fileEvent(0, 3));

        room["mediaGroups"].dispose();

        expect(dispose).toHaveBeenCalled();
        expect(get(room.messages)).toHaveLength(0);
    });
});
