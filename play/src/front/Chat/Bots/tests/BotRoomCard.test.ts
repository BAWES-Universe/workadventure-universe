/**
 * The room card under a Brick's reply: its heading and places, and what it says once Orbit has been asked whether the
 * reader may still open the room, both when it is drawn and at the tap on Visit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { BotRoomLink } from "../BotRoomLink";

const answer = vi.fn<(path: string, options?: { fresh?: boolean }) => Promise<unknown>>();
const visit = vi.fn();

// The game reads its page configuration when its modules load
vi.hoisted(() => {
    (window as unknown as { env: unknown }).env = {};
});

vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable: store } = await import("svelte/store");
    const { i18nObject } = await import("../../../../i18n/i18n-util");
    const { loadAllLocales } = await import("../../../../i18n/i18n-util.sync");
    loadAllLocales();
    const strings = store(i18nObject("en-US"));
    return { LL: strings, default: strings, locale: store("en-US"), setLocale: () => undefined };
});
vi.mock("../../LinkPreview/roomCardData", async () => {
    const { readable: store } = await import("svelte/store");
    return {
        ANSWER_KEPT_MS: 60_000,
        roomCardAccountStore: store(0),
        roomCardAnswer: (path: string, options?: { fresh?: boolean }) => answer(path, options),
    };
});
vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: { login: vi.fn() } }));
vi.mock("../../../Connection/ConnectionManager", () => ({ connectionManager: { goToSignIn: vi.fn() } }));
vi.mock("../../../Stores/GameSceneStore", async () => {
    const { readable: store } = await import("svelte/store");
    const user = { isBot: false };
    const rooms = new Map([["https://play.test/@/bawes/hq/lounge", { users: [user, user, user] }]]);
    return {
        gameSceneStore: store({
            roomUrl: "https://play.test/@/bawes/hq/elsewhere",
            userProviderMerger: Promise.resolve({ usersByRoomStore: store(rooms) }),
            spaceRegistry: { isLiveStreamingStore: store(false) },
        }),
    };
});
vi.mock("../visitBotRoom", () => ({
    roomCardTarget: () => "room",
    visitBotRoom: (...args: unknown[]) => visit(...args),
}));

import BotRoomCard from "../BotRoomCard.svelte";

const link: BotRoomLink = {
    url: "https://play.test/@/bawes/hq/lounge",
    room: "Lounge",
    world: "HQ",
    universe: "BAWES",
};

const open = { status: "open", roomId: "r1", room: "Lounge", world: "HQ", pictureUrl: undefined };

describe("a Brick's room card", () => {
    let target: HTMLElement;
    let card: BotRoomCard | undefined;

    const find = (id: string) => target.querySelector(`[data-testid="${id}"]`);
    // Past every answer already given, then the draw it causes
    const settle = async () => {
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        await tick();
    };
    async function draw(props: { link: BotRoomLink } = { link }) {
        card = new BotRoomCard({ target, props: { ...props, botName: "Sami" } });
        await settle();
    }
    const tap = async () => {
        (find("botRoomCardVisit") as HTMLButtonElement).click();
        await settle();
    };

    beforeEach(() => {
        target = document.body.appendChild(document.createElement("div"));
        answer.mockReset().mockResolvedValue(open);
        visit.mockReset();
    });

    afterEach(() => {
        card?.$destroy();
        card = undefined;
        target.remove();
    });

    it("shows the room with its world and universe, and who is there", async () => {
        await draw();
        expect(target.textContent).toContain("Lounge");
        expect(target.textContent).toContain("HQ");
        expect(target.textContent).toContain("BAWES");
        expect(find("botRoomCardPeople")?.textContent).toContain("3 people here now");
        expect(answer).toHaveBeenCalledWith("/@/bawes/hq/lounge", undefined);
    });

    it("counts nobody for a room they will go to later", async () => {
        await draw({ link: { ...link, later: true } });
        expect(find("botRoomCard")).not.toBeNull();
        expect(find("botRoomCardPeople")).toBeNull();
    });

    it("counts nobody until Orbit says the room may be opened", async () => {
        answer.mockResolvedValue(undefined);
        await draw();
        expect(find("botRoomCard")).not.toBeNull();
        expect(find("botRoomCardPeople")).toBeNull();
    });

    it("says an old card's room cannot be opened any more, and names or counts nothing of it", async () => {
        answer.mockResolvedValue({ status: "unavailable" });
        await draw();
        expect(find("botRoomCard")).toBeNull();
        expect(find("botRoomCardClosed")?.textContent).toContain("You can't open this room");
        expect(target.textContent).not.toContain("Lounge");
        expect(target.textContent).not.toContain("people here now");
    });

    it("asks again at the tap, and goes when the answer is still yes", async () => {
        await draw();
        await tap();
        expect(answer).toHaveBeenLastCalledWith("/@/bawes/hq/lounge", { fresh: true });
        expect(visit).toHaveBeenCalledTimes(1);
    });

    it("stays where it is when the room closed to the reader since the card was drawn", async () => {
        await draw();
        answer.mockResolvedValue({ status: "unavailable" });
        await tap();
        expect(visit).not.toHaveBeenCalled();
        expect(find("botRoomCardClosed")).not.toBeNull();
    });

    it("goes on when Orbit does not answer at the tap, for the room itself to decide", async () => {
        await draw();
        answer.mockRejectedValue(new Error("offline"));
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await tap();
        expect(visit).toHaveBeenCalledTimes(1);
        error.mockRestore();
    });
});
