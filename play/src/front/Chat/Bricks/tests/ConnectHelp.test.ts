import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

const getRegisterHelp = vi.fn();
let initialized = true;
let listener: (() => void) | undefined;
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getRegisterHelp: (token: string) => getRegisterHelp(token) as Promise<string>,
        isInitialized: () => initialized,
        onInitialize: (next: () => void) => {
            listener = next;
            return () => (listener = undefined);
        },
    },
}));
const openBrickChat = vi.fn();
vi.mock("../BrickChat", () => ({ openBrickChat: (id: string) => openBrickChat(id) as Promise<unknown> }));
// Made before the mocks run (vitest lifts them above the imports)
const { bricks } = vi.hoisted(() => {
    const value = { now: [] as { id: string; isDefault: boolean }[] };
    return {
        bricks: {
            subscribe(run: (list: { id: string; isDefault: boolean }[]) => void) {
                run(value.now);
                return () => undefined;
            },
            set(list: { id: string; isDefault: boolean }[]) {
                value.now = list;
            },
        },
    };
});
vi.mock("../MyBricksStore", () => ({ loadMyBricks: () => Promise.resolve(), myBricksStore: bricks }));
const warn = vi.fn();
vi.mock("../../../Stores/ErrorStore", () => ({
    warningMessageStore: { addWarningMessage: (words: string) => warn(words) },
}));
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    return { LL: readable({ chat: { brick: { apps: { directory: { connectHelpFailed: () => "failed" } } } } }) };
});

import { composerWordsRequestStore } from "../../Stores/ComposerWordsRequestStore";
import { startConnectHelp } from "../ConnectHelp";

const settle = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });

describe("Start with your Brick, from an App's page in Orbit", () => {
    beforeEach(() => {
        initialized = true;
        composerWordsRequestStore.set(undefined);
        getRegisterHelp.mockReset().mockResolvedValue("Help me register Universe with Pearl CRM.");
        openBrickChat.mockReset().mockResolvedValue({ id: "!room" });
        warn.mockReset();
        bricks.set([
            { id: "made", isDefault: false },
            { id: "mine", isDefault: true },
        ]);
    });

    it("opens their own Brick's chat with Orbit's words waiting in the box, and sends nothing", async () => {
        startConnectHelp("sealed");
        await settle();
        expect(getRegisterHelp).toHaveBeenCalledWith("sealed");
        expect(openBrickChat).toHaveBeenCalledWith("mine");
        expect(get(composerWordsRequestStore)).toEqual({
            roomId: "!room",
            words: "Help me register Universe with Pearl CRM.",
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it("waits until the game can ask Orbit", async () => {
        initialized = false;
        startConnectHelp("sealed");
        expect(getRegisterHelp).not.toHaveBeenCalled();
        listener?.();
        await settle();
        expect(openBrickChat).toHaveBeenCalledWith("mine");
    });

    it("says so when Orbit refuses the link, and opens nothing", async () => {
        getRegisterHelp.mockRejectedValue(new Error("403"));
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        startConnectHelp("old");
        await settle();
        expect(openBrickChat).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith("failed");
    });

    it("says so when the chat could not be opened, and a second start puts the words in the box", async () => {
        openBrickChat.mockResolvedValueOnce(undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        startConnectHelp("sealed");
        await settle();
        expect(warn).toHaveBeenCalledWith("failed");
        expect(get(composerWordsRequestStore)).toBeUndefined();

        warn.mockReset();
        startConnectHelp("sealed");
        await settle();
        expect(warn).not.toHaveBeenCalled();
        expect(get(composerWordsRequestStore)).toEqual({
            roomId: "!room",
            words: "Help me register Universe with Pearl CRM.",
        });
    });
});
