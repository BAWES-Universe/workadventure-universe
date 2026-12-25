import { beforeEach, describe, expect, it, vi } from "vitest";
import { localUserStore } from "./LocalUserStore";

vi.mock("../Enum/EnvironmentVariable.ts", () => {
    return {
        PEER_SCREEN_SHARE_RECOMMENDED_BANDWIDTH: 0,
        PEER_VIDEO_RECOMMENDED_BANDWIDTH: 0,
        MAX_USERNAME_LENGTH: 10,
    };
});

describe("the last room", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("is never a walk through a map", async () => {
        await localUserStore.setLastRoomUrl("http://play.test/@/u/w/office");
        await localUserStore.setLastRoomUrl("http://play.test/@/u/w/_try-map-0123456789abcdef");
        await localUserStore.setLastRoomUrl("http://play.test/@/u/w/_check-map-0123456789abcdef#start");

        expect(localUserStore.getLastRoomUrl()).toBe("http://play.test/@/u/w/office");
    });
});
