import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeAvatar, changeCompanion, changeName } from "../saveChange";

const mocks = vi.hoisted(() => ({
    saveAccountName: vi.fn(),
    saveTextures: vi.fn(),
    saveCompanionTexture: vi.fn(),
    changeAppearance: vi.fn(),
    applyOwnAppearance: vi.fn(),
    isLogged: vi.fn(),
    setName: vi.fn(),
    keepCompanion: vi.fn(),
    getLocalUser: vi.fn(),
    storedTokenIsAccounts: vi.fn(),
    setPlayerName: vi.fn(),
    setCharacterTextureIds: vi.fn(),
    setCompanionTextureId: vi.fn(),
}));

vi.mock("../../../Connection/ConnectionManager", () => ({
    connectionManager: {
        saveAccountName: mocks.saveAccountName,
        saveTextures: mocks.saveTextures,
        saveCompanionTexture: mocks.saveCompanionTexture,
    },
}));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: {
        isLogged: mocks.isLogged,
        setName: mocks.setName,
        setCompanionTextureId: mocks.keepCompanion,
        getLocalUser: mocks.getLocalUser,
        storedTokenIsAccounts: mocks.storedTokenIsAccounts,
    },
}));
vi.mock("../../../Connection/Capabilities", () => ({ hasCapability: () => "v1" }));
vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        getCurrentGameScene: () => ({
            connection: { changeAppearance: mocks.changeAppearance },
            applyOwnAppearance: mocks.applyOwnAppearance,
        }),
        setPlayerName: mocks.setPlayerName,
        setCharacterTextureIds: mocks.setCharacterTextureIds,
        setCompanionTextureId: mocks.setCompanionTextureId,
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
        mocks.getLocalUser.mockReturnValue({ uuid: "me" });
        mocks.storedTokenIsAccounts.mockReturnValue(true);
    });

    it("shows the others only what was saved, then puts it on your own screen", async () => {
        expect(await changeAvatar(["body1"])).toBe("saved");
        expect(mocks.changeAppearance).toHaveBeenCalledWith({ characterTextureIds: ["body1"] });
        expect(mocks.applyOwnAppearance).toHaveBeenCalledWith({ characterTextureIds: ["body1"] }, shown, true);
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

    it("keeps on the device what the account took, so that joining again does not bring the old one back", async () => {
        mocks.changeAppearance.mockRejectedValue(new Error("connection lost"));
        await changeName("Sara");
        await changeAvatar(["body1"]);
        await changeCompanion("dog1");

        expect(mocks.setPlayerName).toHaveBeenCalledWith("Sara");
        expect(mocks.setName).toHaveBeenCalledWith("Sara", true);
        expect(mocks.setCharacterTextureIds).toHaveBeenCalledWith(["body1"], true);
        // The account has the companion: the device keeps no copy for whoever uses it next
        expect(mocks.keepCompanion).not.toHaveBeenCalled();
        expect(mocks.setCompanionTextureId).toHaveBeenCalledWith("dog1");
    });

    it("does not keep the name on the device when another tab signed someone else in meanwhile", async () => {
        mocks.changeAppearance.mockImplementation(() => {
            mocks.getLocalUser.mockReturnValue({ uuid: "someone-else" });
            return Promise.resolve(shown);
        });
        expect(await changeName("Sara")).toBe("saved");
        expect(mocks.applyOwnAppearance).toHaveBeenCalledWith({ name: "Sara" }, shown, false);

        mocks.getLocalUser.mockReturnValue({ uuid: "me" });
        mocks.changeAppearance.mockImplementation(() => {
            mocks.getLocalUser.mockReturnValue({ uuid: "someone-else" });
            return Promise.reject(new Error("connection lost"));
        });
        expect(await changeName("Sara")).toBe("notShown");
        expect(mocks.setName).not.toHaveBeenCalled();
    });

    it("keeps nothing on the device when you signed out before the room answered", async () => {
        mocks.changeAppearance.mockImplementation(() => {
            mocks.storedTokenIsAccounts.mockReturnValue(false);
            return Promise.resolve(shown);
        });
        expect(await changeCompanion("dog1")).toBe("saved");
        expect(mocks.applyOwnAppearance).toHaveBeenCalledWith({ companionTextureId: "dog1" }, shown, false);
    });

    it("keeps no avatar on the device when you signed out before the room answered", async () => {
        const signOut = () => mocks.storedTokenIsAccounts.mockReturnValue(false);
        mocks.changeAppearance.mockImplementation(() => {
            signOut();
            return Promise.resolve(shown);
        });
        expect(await changeAvatar(["body1"])).toBe("saved");
        expect(mocks.applyOwnAppearance).toHaveBeenCalledWith({ characterTextureIds: ["body1"] }, shown, false);

        mocks.storedTokenIsAccounts.mockReturnValue(true);
        mocks.changeAppearance.mockImplementation(() => {
            signOut();
            return Promise.reject(new Error("connection lost"));
        });
        expect(await changeAvatar(["body1"])).toBe("notShown");
        expect(mocks.setCharacterTextureIds).toHaveBeenCalledWith(["body1"], false);
    });

    it("tells a guest nothing changed when the room could not be told: they have nothing saved", async () => {
        mocks.isLogged.mockReturnValue(false);
        mocks.saveAccountName.mockResolvedValue("skipped");
        mocks.changeAppearance.mockRejectedValue(new Error("timeout"));
        expect(await changeName("Sara")).toBe("failed");
        expect(await changeAvatar(["body1"])).toBe("failed");
        expect(mocks.setPlayerName).not.toHaveBeenCalled();
        expect(mocks.setCharacterTextureIds).not.toHaveBeenCalled();
    });

    it("asks for no companion with an empty id", async () => {
        expect(await changeCompanion(null)).toBe("saved");
        expect(mocks.changeAppearance).toHaveBeenCalledWith({ companionTextureId: "" });
    });
});
