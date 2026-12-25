import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

// The tests run Svelte's server build, where onMount does nothing; the screens need the browser one
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));

const mocks = vi.hoisted(() => ({
    changeName: vi.fn(),
    changeAvatar: vi.fn(),
    changeCompanion: vi.fn(),
    fetchCompanionList: vi.fn(),
    saveTextures: vi.fn(),
    saveName: vi.fn(),
    saveCompanionTexture: vi.fn(),
    leaveGame: vi.fn(),
    tryResumingGame: vi.fn(),
    tryToStopScene: vi.fn(),
}));

vi.mock("../../You/saveChange", () => ({
    changeName: mocks.changeName,
    changeAvatar: mocks.changeAvatar,
    changeCompanion: mocks.changeCompanion,
}));
vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        currentMapRoom: { href: "http://play.test/@/u/w/r" },
        currentStartedRoom: {},
        canResumeGame: false,
        getPlayerName: () => "Rana",
        getCharacterTextureIds: () => ["teal"],
        leaveGame: mocks.leaveGame,
        tryResumingGame: mocks.tryResumingGame,
        tryToStopScene: mocks.tryToStopScene,
    },
}));
vi.mock("../../../Connection/ConnectionManager", () => ({
    connectionManager: {
        saveTextures: mocks.saveTextures,
        saveName: mocks.saveName,
        saveCompanionTexture: mocks.saveCompanionTexture,
    },
}));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getCompanionTextureId: () => "rusty" },
}));
vi.mock("../../../Stores/EmoteStore", async () => ({
    emoteMenuStore: (await import("svelte/store")).writable(false),
}));
vi.mock("../../../Stores/ChatStore", async () => ({
    chatInputFocusStore: (await import("svelte/store")).writable(false),
}));
vi.mock("../../../Connection/LocalUserUtils", () => ({
    areCharacterTexturesValid: () => true,
    isUserNameTooLong: (name: string) => name.length > 20,
    isUserNameValid: (name: string) => !name.includes("<"),
}));
vi.mock("../../../Administration/AnalyticsClient", () => ({
    analyticsClient: { validationWoka: vi.fn(), validationName: vi.fn(), selectCompanion: vi.fn() },
}));
vi.mock("../../../Enum/EnvironmentVariable", () => ({ MAX_USERNAME_LENGTH: 20 }));
vi.mock("../../../Phaser/Login/LoginScene", () => ({ LoginSceneName: "LoginScene" }));
vi.mock("../../../Phaser/Login/SelectCompanionScene", () => ({ SelectCompanionSceneName: "SelectCompanionScene" }));
vi.mock("../../../Phaser/Login/SelectCharacterScene", () => ({ SelectCharacterSceneName: "SelectCharacterScene" }));
vi.mock("../../../Phaser/Login/EnableCameraScene", () => ({ EnableCameraSceneName: "EnableCameraScene" }));
vi.mock("../../../Stores/JoinDesktopStore", async () => ({
    joinDesktopStore: (await import("svelte/store")).readable(false),
}));
vi.mock("../../Join/JoinLegal.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../Join/MyWoka.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../Join/SheetSprite.svelte", async () => await import("./Nothing.svelte"));
vi.mock("../../Woka/WokaData", () => ({
    wokaBodyPartOrder: ["body", "eyes", "hair", "clothes", "hat", "accessory", "woka"],
    fetchCompanionList: mocks.fetchCompanionList,
    fetchWokaData: () =>
        Promise.resolve({
            woka: {
                collections: [
                    {
                        name: "Everyday",
                        position: 0,
                        textures: [
                            { id: "teal", name: "Teal", url: "/teal.png", position: 0 },
                            { id: "plum", name: "Plum", url: "/plum.png", position: 1 },
                        ],
                    },
                ],
            },
        }),
    fetchWokaMine: () => Promise.resolve(undefined),
    getWokaTextureUrl: (url: string) => url,
    texturesByPart: () => ({}),
}));
vi.mock("../../../../i18n/i18n-svelte", async () => (await import("../../Woka/tests/i18nStub")).i18nStub);

import type { Game } from "../../../Phaser/Game/Game";
import { roomScreenStore, type RoomScreen as Screen } from "../../../Stores/RoomScreenStore";
import { enableUserInputsStore } from "../../../Stores/UserInputStore";
import { settle, stubBrowser } from "../../Woka/tests/i18nStub";
import RoomScreen from "../RoomScreen.svelte";

const game = { scene: { getScene: () => null } } as unknown as Game;

describe("a screen opened on top of the room", () => {
    let component: RoomScreen | undefined;
    let target: HTMLElement;

    async function open(screen: Screen) {
        roomScreenStore.set(screen);
        component = new RoomScreen({ target, props: { game, screen } });
        await settle();
    }

    async function click(selector: string) {
        const element = target.querySelector<HTMLElement>(selector);
        expect(element).not.toBeNull();
        element?.click();
        await settle();
    }

    const alert = () => target.querySelector("[role=alert], .u-join-error")?.textContent;

    beforeEach(() => {
        stubBrowser();
        window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
        vi.clearAllMocks();
        mocks.fetchCompanionList.mockResolvedValue([
            {
                name: "Dogs",
                position: 0,
                textures: [
                    { id: "rusty", name: "Rusty", url: "/rusty.png" },
                    { id: "biscuit", name: "Biscuit", url: "/biscuit.png" },
                ],
            },
        ]);
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
        roomScreenStore.set(undefined);
    });

    /** Nothing was saved, and the game was never left or started again. */
    function nothingHappened() {
        for (const [name, mock] of Object.entries(mocks)) {
            if (name !== "fetchCompanionList") expect(mock, name).not.toHaveBeenCalled();
        }
    }

    it.each([
        ["name", ".loginSceneBack"],
        ["avatar", ".selectCharacterSceneClose"],
        ["companion", ".selectCompanionSceneClose"],
    ] as const)("closes the %s screen without changing anything", async (screen, close) => {
        await open(screen);
        await click(close);

        expect(get(roomScreenStore)).toBeUndefined();
        nothingHappened();
    });

    it("takes the game's keys while it is open", async () => {
        await open("avatar");
        expect(get(enableUserInputsStore)).toBe(false);
        await click(".selectCharacterSceneClose");
        expect(get(enableUserInputsStore)).toBe(true);
    });

    it("saves the avatar, shows it to the room and closes, without leaving the game", async () => {
        mocks.changeAvatar.mockResolvedValue("saved");
        await open("avatar");
        await click("#woka-plum");
        await click(".selectCharacterSceneFormSubmit");

        expect(mocks.changeAvatar).toHaveBeenCalledWith(["plum"]);
        expect(get(roomScreenStore)).toBeUndefined();
        expect(mocks.leaveGame).not.toHaveBeenCalled();
        expect(mocks.tryResumingGame).not.toHaveBeenCalled();
    });

    it.each([
        ["failed", "woka.selectWoka.saveFailed"],
        ["notAllowed", "woka.selectWoka.saveNotAllowed"],
        ["notShown", "you.notShown"],
    ])("keeps the avatar screen open and says why when the save ends %s", async (outcome, message) => {
        mocks.changeAvatar.mockResolvedValue(outcome);
        await open("avatar");
        await click(".selectCharacterSceneFormSubmit");

        expect(alert()).toContain(message);
        expect(get(roomScreenStore)).toBe("avatar");
    });

    it("opens on your companion and saves the one you pick", async () => {
        mocks.changeCompanion.mockResolvedValue("saved");
        await open("companion");
        expect(target.querySelector("#companion-rusty")?.getAttribute("aria-checked")).toBe("true");
        await click("#companion-biscuit");
        await click(".selectCompanionSceneFormSubmit");

        expect(mocks.changeCompanion).toHaveBeenCalledWith("biscuit");
        expect(get(roomScreenStore)).toBeUndefined();
    });

    it("saves no companion for None", async () => {
        mocks.changeCompanion.mockResolvedValue("saved");
        await open("companion");
        await click("#companion-none");
        await click(".selectCompanionSceneFormSubmit");

        expect(mocks.changeCompanion).toHaveBeenCalledWith(null);
    });

    it("cannot save 'None' over your companion while the list is not there", async () => {
        mocks.fetchCompanionList.mockRejectedValue(new Error("offline"));
        await open("companion");

        expect(alert()).toContain("you.companionsDidNotLoad");
        expect(target.querySelector<HTMLButtonElement>(".selectCompanionSceneFormSubmit")?.disabled).toBe(true);
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
        document.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
        await settle();
        expect(mocks.changeCompanion).not.toHaveBeenCalled();
    });

    it.each([
        ["avatar", ".selectCharacterSceneFormSubmit", ".selectCharacterSceneClose"],
        ["companion", ".selectCompanionSceneFormSubmit", ".selectCompanionSceneClose"],
    ] as const)("does not close the next screen when a slow %s save ends", async (screen, submit, close) => {
        let finish: (outcome: string) => void = () => undefined;
        const slow = new Promise((resolve) => {
            finish = resolve;
        });
        mocks.changeAvatar.mockReturnValue(slow);
        mocks.changeCompanion.mockReturnValue(slow);
        await open(screen);
        await click(submit);
        await click(close);
        component?.$destroy();
        await open("name");

        finish("saved");
        await settle();
        expect(get(roomScreenStore)).toBe("name");
    });

    async function typeName(name: string) {
        const input = target.querySelector<HTMLInputElement>("[data-testid=loginSceneNameInput]");
        expect(input?.value).toBe("Rana");
        if (input) input.value = name;
        input?.dispatchEvent(new Event("input"));
        await settle();
        target.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
        await settle();
    }

    it("saves the name typed and closes", async () => {
        mocks.changeName.mockResolvedValue("saved");
        await open("name");
        await typeName("  Noura  ");

        expect(mocks.changeName).toHaveBeenCalledWith("Noura");
        expect(get(roomScreenStore)).toBeUndefined();
        expect(mocks.saveName).not.toHaveBeenCalled();
    });

    it.each([
        ["failed", "you.nameFailed"],
        ["notShown", "you.notShown"],
    ])("keeps the name screen open and says why when the save ends %s", async (outcome, message) => {
        mocks.changeName.mockResolvedValue(outcome);
        await open("name");
        await typeName("Noura");

        expect(alert()).toContain(message);
        expect(get(roomScreenStore)).toBe("name");
    });

    it.each([
        ["<b>", "login.input.name.notValidError"],
        ["a name far too long for here", "login.input.name.tooLongError"],
    ])("refuses the name %s as at the door", async (name, message) => {
        await open("name");
        await typeName(name);

        expect(alert()).toContain(message);
        expect(mocks.changeName).not.toHaveBeenCalled();
    });
});
