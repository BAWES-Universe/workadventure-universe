import { describe, expect, it } from "vitest";
import { scriptSenderId, spaceUserIdInMyRoom } from "./SpaceUserIds";

const ROOM = "https://play.test/@/acme/hq/lobby";

describe("space user ids", () => {
    it("finds another avatar of your room from your own id", () => {
        expect(spaceUserIdInMyRoom("3f2a_7", 12)).toBe("3f2a_12");
    });

    it("gives map scripts the room's url for your room only", () => {
        expect(scriptSenderId("3f2a_12", "3f2a_7", ROOM)).toBe(`${ROOM}_12`);
        expect(scriptSenderId("9b1c_12", "3f2a_7", ROOM)).toBe("9b1c_12");
        expect(scriptSenderId("9b1c_12", "", ROOM)).toBe("9b1c_12");
    });
});
