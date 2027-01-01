/**
 * The room card under a Brick's reply: its heading and places, and what it says once Orbit has been asked whether the
 * reader may still open the room, both when it is drawn and at the tap on Visit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable as store } from "svelte/store";
import type { BotRoomLink } from "../BotRoomLink";

const answer = vi.fn<(path: string, options?: { fresh?: boolean }) => Promise<unknown>>();
const goToPage = vi.fn();
const walkToPartner = vi.fn();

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
// Supply the context symbol without starting the map and its live presence services.
vi.mock("../../Components/Room/DirectChat/DirectPartnerStore", () => ({
    DIRECT_PARTNER_CONTEXT: Symbol("directPartner"),
}));
// Where Visit goes is decided by the real resolver: only the two ways of going there are stood in for
vi.mock("../../Components/Room/DirectChat/PartnerActions", () => ({
    walkToPartner: (...args: unknown[]) => walkToPartner(...args),
}));
vi.mock("../../../Api/ScriptUtils", () => ({ scriptUtils: { goToPage: (url: string) => goToPage(url) } }));

import BotRoomCard from "../BotRoomCard.svelte";
import { DIRECT_PARTNER_CONTEXT } from "../../Components/Room/DirectChat/DirectPartnerStore";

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
    /** `brickAt`: the room the Brick's avatar stands in, when it has one on a map. */
    async function draw(props: { link: BotRoomLink } = { link }, brickAt?: string) {
        const partner = brickAt ? { user: { playUri: brickAt }, actions: { walkTo: true, locate: true } } : undefined;
        card = new BotRoomCard({
            target,
            props: { ...props, botName: "Brick" },
            context: new Map([[DIRECT_PARTNER_CONTEXT, store(partner)]]),
        });
        await settle();
    }
    const tap = async () => {
        (find("botRoomCardVisit") as HTMLButtonElement).click();
        await settle();
    };

    beforeEach(() => {
        target = document.body.appendChild(document.createElement("div"));
        answer.mockReset().mockResolvedValue(open);
        goToPage.mockReset();
        walkToPartner.mockReset();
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
        expect(find("botRoomCardPicture")).not.toBeNull();
        expect(find("botRoomCardVisit")).not.toBeNull();
    });

    it("counts nobody until Orbit says the room may be opened", async () => {
        answer.mockResolvedValue(undefined);
        await draw();
        expect(find("botRoomCard")).not.toBeNull();
        expect(find("botRoomCardPeople")).toBeNull();
        expect(find("botRoomCardPicture")).toBeNull();
        expect(find("botRoomCardVisit")).toBeNull();
        expect(target.textContent).not.toContain("Lounge");
    });

    it("discards a Visit response when its card has been removed", async () => {
        await draw();
        let finish!: (value: unknown) => void;
        answer.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        );
        await tap();
        card?.$destroy();
        card = undefined;
        finish(open);
        await settle();
        expect(goToPage).not.toHaveBeenCalled();
        expect(walkToPartner).not.toHaveBeenCalled();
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
        expect(goToPage).toHaveBeenCalledWith(link.url);
    });

    it("stays where it is when the room closed to the reader since the card was drawn", async () => {
        await draw();
        answer.mockResolvedValue({ status: "unavailable" });
        await tap();
        expect(goToPage).not.toHaveBeenCalled();
        expect(find("botRoomCardClosed")).not.toBeNull();
    });

    it("goes on when Orbit does not answer at the tap, for the room itself to decide", async () => {
        await draw();
        answer.mockRejectedValue(new Error("offline"));
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await tap();
        expect(goToPage).toHaveBeenCalledWith(link.url);
        error.mockRestore();
    });

    it("goes into the card's room, not to the Brick, when the Brick stands in another one", async () => {
        await draw({ link }, "https://play.test/@/bawes/hq/cafe");
        await tap();
        expect(walkToPartner).not.toHaveBeenCalled();
        expect(goToPage).toHaveBeenCalledWith(link.url);
    });

    it("walks to the Brick when it stands in the card's room", async () => {
        await draw({ link }, `${link.url}#start`);
        await tap();
        expect(walkToPartner).toHaveBeenCalledTimes(1);
        expect(goToPage).not.toHaveBeenCalled();
    });

    it("says you are in this room, though the Brick stands in another one", async () => {
        // The reader's own room, as the scene stub has it
        await draw(
            { link: { ...link, url: "https://play.test/@/bawes/hq/elsewhere" } },
            "https://play.test/@/bawes/hq/cafe"
        );
        expect(find("botRoomCardHere")).not.toBeNull();
        expect(find("botRoomCardVisit")).toBeNull();
    });
});
