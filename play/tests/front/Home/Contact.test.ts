import { readable } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mayWriteTo } from "../../../src/front/Home/Contact";
import type { HomePerson } from "../../../src/front/Home/People";

const { chats, whoMayWrite } = vi.hoisted(() => ({ chats: new Map<string, string>(), whoMayWrite: vi.fn() }));
vi.mock("../../../src/front/external-modules/bots/services/BotApiService", () => ({
    botApiService: { isInitialized: () => true, whoMayWrite },
}));
vi.mock("../../../src/front/Phaser/Game/GameManager", () => ({
    gameManager: {
        getChatConnection: () =>
            Promise.resolve({
                getDirectRoomFor: (chatId: string) => {
                    const membership = chats.get(chatId);
                    return membership && { myMembership: readable(membership) };
                },
            }),
    },
}));

const person = (change: Partial<HomePerson> = {}): HomePerson => ({
    uuid: "dana",
    name: "Dana",
    chatId: "@dana:test",
    woka: [],
    online: true,
    friend: false,
    known: true,
    reachable: true,
    invitable: true,
    ...change,
});

describe("mayWriteTo", () => {
    beforeEach(() => {
        chats.clear();
        whoMayWrite.mockReset();
        whoMayWrite.mockResolvedValue({ reachable: ["@dana:test"], blocked: [] });
    });

    it("lets a friend be written to without asking anyone", async () => {
        expect(await mayWriteTo(person({ friend: true }))).toBe(true);
        expect(whoMayWrite).not.toHaveBeenCalled();
    });

    it("goes on with a chat you have, whoever you are to each other now", async () => {
        chats.set("@dana:test", "join");
        expect(await mayWriteTo(person({ known: false, reachable: false }))).toBe(true);
    });

    it("asks a stranger first, also when a chat with them was left", async () => {
        chats.set("@dana:test", "leave");
        expect(await mayWriteTo(person({ known: false, reachable: false }))).toBe(false);
    });

    it("has Orbit say so at that moment for someone of your universe", async () => {
        expect(await mayWriteTo(person())).toBe(true);
        whoMayWrite.mockResolvedValue({ reachable: [], blocked: [] });
        expect(await mayWriteTo(person())).toBe(false);
    });
});
