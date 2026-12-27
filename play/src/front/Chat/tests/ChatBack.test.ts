import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../Connection/Matrix/MatrixSecurity", () => ({ matrixSecurity: {} }));
vi.mock("../../Administration/AnalyticsClient", () => ({ analyticsClient: {} }));
vi.mock("../../Enum/EnvironmentVariable", () => ({ ENABLE_CHAT: true }));

import { chatVisibilityStore } from "../../Stores/ChatStore";
import { selectedRoomStore } from "../Stores/SelectRoomStore";
import { selectedChatMessageToReply, shouldRestoreChatStateStore } from "../Stores/ChatStore";
import { openProfileRoomIdStore } from "../Stores/PartnerProfileStore";
import { openArtifactsListStore, openRoomDetailsIdStore, openSharedItemsStore } from "../Stores/ChatDetailsStore";
import type { ChatRoom } from "../Connection/ChatConnection";
import {
    chatDepth,
    chatDepthStore,
    chatPanelWidthStore,
    closeChatLevel,
    leaveChat,
    leaveChatForBricksPage,
} from "../ChatBack";

const room = { id: "!room", isEncrypted: { subscribe: (run: (value: boolean) => void) => (run(false), () => {}) } };

function openRoom() {
    selectedRoomStore.set(room as unknown as ChatRoom);
}

describe("chatDepth", () => {
    it("counts the open levels of the chat on screen", () => {
        expect(chatDepth(true, undefined, undefined, undefined, undefined)).toBe(0);
        expect(chatDepth(false, "!room", "!room", undefined, "!room")).toBe(0);
        expect(chatDepth(true, "!room", undefined, undefined, undefined)).toBe(1);
        expect(chatDepth(true, "!room", "!room", undefined, undefined)).toBe(2);
        expect(chatDepth(true, "!room", undefined, "!room", undefined)).toBe(2);
        expect(chatDepth(true, "!room", undefined, "!room", "!room")).toBe(3);
        // Opened straight over the conversation.
        expect(chatDepth(true, "!room", undefined, undefined, "!room")).toBe(2);
    });

    it("ignores what was left open for another chat", () => {
        expect(chatDepth(true, "!room", "!other", "!other", "!other")).toBe(1);
    });
});

describe("closeChatLevel", () => {
    beforeEach(() => {
        leaveChat();
        chatVisibilityStore.set(true);
    });

    it("goes back one level at a time, down to all chats", () => {
        openRoom();
        openRoomDetailsIdStore.set("!room");
        openSharedItemsStore.set({ roomId: "!room", tab: "media" });
        expect(get(chatDepthStore)).toBe(3);

        closeChatLevel();
        expect(get(openSharedItemsStore)).toBeUndefined();
        expect(get(openRoomDetailsIdStore)).toBe("!room");
        expect(get(chatDepthStore)).toBe(2);

        closeChatLevel();
        expect(get(openRoomDetailsIdStore)).toBeUndefined();
        expect(get(selectedRoomStore)).toBe(room);
        expect(get(chatDepthStore)).toBe(1);

        closeChatLevel();
        expect(get(selectedRoomStore)).toBeUndefined();
        expect(get(chatDepthStore)).toBe(0);

        // On all chats: nothing more to close.
        closeChatLevel();
        expect(get(chatDepthStore)).toBe(0);
    });

    it("closes a chat's Artifacts page back to the profile it was opened from", () => {
        openRoom();
        openProfileRoomIdStore.set("!room");
        openArtifactsListStore.set("!room");
        expect(get(chatDepthStore)).toBe(3);
        closeChatLevel();
        expect(get(openArtifactsListStore)).toBeUndefined();
        expect(get(openProfileRoomIdStore)).toBe("!room");
        leaveChat();
        expect(get(openArtifactsListStore)).toBeUndefined();
    });

    it("closes a direct chat's profile like a group's details", () => {
        openRoom();
        openProfileRoomIdStore.set("!room");
        closeChatLevel();
        expect(get(openProfileRoomIdStore)).toBeUndefined();
        expect(get(selectedRoomStore)).toBe(room);
    });

    it("leaving the conversation drops the restore, and leaves the reply for the message box to keep", () => {
        openRoom();
        selectedChatMessageToReply.set({ id: "m" } as never);
        shouldRestoreChatStateStore.set(true);
        closeChatLevel();
        // The box saves it with this chat's draft and then lets it go (MessageInputBar.reply.test.ts)
        expect(get(selectedChatMessageToReply)).toEqual({ id: "m" });
        expect(get(shouldRestoreChatStateStore)).toBe(false);
    });
});

describe("leaveChatForBricksPage", () => {
    beforeEach(() => {
        leaveChat();
        chatVisibilityStore.set(true);
    });

    it("keeps the conversation open on a wide panel and closes only what was open over it", () => {
        chatPanelWidthStore.set(670);
        openRoom();
        openProfileRoomIdStore.set("!room");
        selectedChatMessageToReply.set(null);

        expect(leaveChatForBricksPage()).toBe(true);
        expect(get(selectedRoomStore)).toBe(room);
        expect(get(openProfileRoomIdStore)).toBeUndefined();
    });

    it("leaves the conversation on a narrow panel, as before", () => {
        chatPanelWidthStore.set(669);
        openRoom();
        openProfileRoomIdStore.set("!room");

        expect(leaveChatForBricksPage()).toBe(false);
        expect(get(selectedRoomStore)).toBeUndefined();
        expect(get(openProfileRoomIdStore)).toBeUndefined();
    });

    it("has nothing to keep on all chats", () => {
        chatPanelWidthStore.set(1000);
        expect(leaveChatForBricksPage()).toBe(false);
        expect(get(selectedRoomStore)).toBeUndefined();
    });
});
