import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeAvatar, changeCompanion, changeName } from "../saveChange";

const mocks = vi.hoisted(() => ({
    saveAccountName: vi.fn(),
    saveTextures: vi.fn(),
    saveCompanionTexture: vi.fn(),
    changeAppearance: vi.fn(),
    applyOwnAppearance: vi.fn(),
    isLogged: vi.fn(),
}));

vi.mock("../../../Connection/ConnectionManager", () => ({
    connectionManager: {
        saveAccountName: mocks.saveAccountName,
        saveTextures: mocks.saveTextures,
        saveCompanionTexture: mocks.saveCompanionTexture,
    },
}));
vi.mock("../../../Connection/LocalUserStore", () => ({ localUserStore: { isLogged: mocks.isLogged } }));
vi.mock("../../../Connection/Capabilities", () => ({ hasCapability: () => "v1" }));
vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        getCurrentGameScene: () => ({
            connection: { changeAppearance: mocks.changeAppearance },
            applyOwnAppearance: mocks.applyOwnAppearance,
        }),
    },
}));

const shown = { name: "Sara", characterTextures: [], companionTexture: undefined };

describe("saving a change made in the room", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.saveAccountName.mockResolvedValue("saved");
        mocks.saveTextures.mockResolvedValue("saved");
        mocks.saveCompanionTexture.mockResolvedValue("saved");
        mocks.changeAppearance.mockResolvedValue(shown);
        mocks.isLogged.mockReturnValue(true);
    });

    it("shows the others only what was saved, then puts it on your own screen", async () => {
        expect(await changeAvatar(["body1"])).toBe("saved");
        expect(mocks.changeAppearance).toHaveBeenCalledWith({ characterTextureIds: ["body1"] });
        expect(mocks.applyOwnAppearance).toHaveBeenCalledWith({ characterTextureIds: ["body1"] }, shown);
    });

    it.each(["notAllowed", "failed"])("changes nothing when the save is %s", async (result) => {
        mocks.saveTextures.mockResolvedValue(result);
        mocks.saveCompanionTexture.mockResolvedValue(result);
        expect(await changeAvatar(["body1"])).toBe(result);
        expect(await changeCompanion("dog1")).toBe(result);
        expect(mocks.changeAppearance).not.toHaveBeenCalled();
    });

    it("keeps the name you had when your account could not take the new one", async () => {
        mocks.saveAccountName.mockResolvedValue("failed");
        expect(await changeName("Sara")).toBe("failed");
        expect(mocks.changeAppearance).not.toHaveBeenCalled();
    });

    it("says it is saved but not shown yet, when only the room could not be told", async () => {
        mocks.changeAppearance.mockRejectedValue(new Error("timeout"));
        expect(await changeName("Sara")).toBe("notShown");
        expect(await changeAvatar(["body1"])).toBe("notShown");
        expect(await changeCompanion(null)).toBe("notShown");
        expect(mocks.applyOwnAppearance).not.toHaveBeenCalled();
    });

    it("tells a guest nothing changed when the room could not be told: they have nothing saved", async () => {
        mocks.isLogged.mockReturnValue(false);
        mocks.saveAccountName.mockResolvedValue("skipped");
        mocks.changeAppearance.mockRejectedValue(new Error("timeout"));
        expect(await changeName("Sara")).toBe("failed");
        expect(await changeAvatar(["body1"])).toBe("failed");
    });

    it("asks for no companion with an empty id", async () => {
        expect(await changeCompanion(null)).toBe("saved");
        expect(mocks.changeAppearance).toHaveBeenCalledWith({ companionTextureId: "" });
    });
});
