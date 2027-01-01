import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../Connection/Matrix/MatrixSecurity", () => ({ matrixSecurity: {} }));
vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: { openMessageList: vi.fn() } }));
vi.mock("../../../Enum/EnvironmentVariable", () => ({ ENABLE_CHAT: true }));
vi.mock("../../../external-modules/bots/brickMindWish", () => ({ askBrickMind: vi.fn() }));

import { selectedRoomStore } from "../../Stores/SelectRoomStore";
import { bricksPageOpenStore } from "../../Stores/ChatStore";
import { openProfileRoomIdStore } from "../../Stores/PartnerProfileStore";
import type { ChatRoom } from "../../Connection/ChatConnection";
import { chatPanelWidthStore } from "../../ChatBack";
import { openAppsPage } from "../Apps/OpenApps";
import { openGoalsPage } from "../OpenGoals";
import { openUsagePage } from "../OpenUsage";
import { openBrickPage, takeBrickPageRequest } from "../Templates/OpenBrick";

const room = { id: "!brick" } as unknown as ChatRoom;

describe("opening a Brick's settings from its chat", () => {
    beforeEach(() => {
        selectedRoomStore.set(room);
        openProfileRoomIdStore.set("!brick");
        bricksPageOpenStore.set(false);
        takeBrickPageRequest();
    });

    it("keeps that chat open on the right on a wide window, with its profile closed", () => {
        chatPanelWidthStore.set(900);
        openBrickPage("b1", { backToChat: true });

        expect(get(selectedRoomStore)).toBe(room);
        expect(get(openProfileRoomIdStore)).toBeUndefined();
        expect(get(bricksPageOpenStore)).toBe(true);
        expect(takeBrickPageRequest()).toEqual({ backToChat: true, chatKept: true });
    });

    it("leaves the chat for the page on a phone, as before", () => {
        chatPanelWidthStore.set(400);
        openBrickPage("b1", { backToChat: true });

        expect(get(selectedRoomStore)).toBeUndefined();
        expect(get(bricksPageOpenStore)).toBe(true);
        expect(takeBrickPageRequest()).toEqual({ backToChat: true, chatKept: false });
    });

    it("keeps the chat open when Apps, Goals or Usage open from it on a wide window", () => {
        chatPanelWidthStore.set(900);
        for (const open of [() => openAppsPage(), () => openGoalsPage(), () => openUsagePage()]) {
            selectedRoomStore.set(room);
            open();
            expect(get(selectedRoomStore)).toBe(room);
            expect(get(bricksPageOpenStore)).toBe(true);
        }
    });
});
