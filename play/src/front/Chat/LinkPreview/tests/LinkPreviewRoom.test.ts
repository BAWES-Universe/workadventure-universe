// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

// The tests run Svelte's server build; the card's buttons and later updates need the client one
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../Connection/ConnectionManager", () => ({
    connectionManager: { applications: [], youtubeToolActivated: true, goToSignIn: vi.fn() },
}));
vi.mock("../../../Stores/CoWebsiteStore", () => ({
    coWebsites: { add: vi.fn() },
    openedByPersonCoWebsite: <T>(coWebsite: T) => coWebsite,
}));
vi.mock("../../../WebRtc/CoWebsite/SimpleCoWebsite", () => ({ SimpleCoWebsite: class {} }));
vi.mock("../../../WebRtc/CoWebsite/ArtifactCoWebsite", () => ({ ArtifactCoWebsite: class {} }));
vi.mock("../../../Artifacts/artifactLinkCard", () => ({
    artifactIdOfLink: () => undefined,
    linkedArtifactCard: vi.fn(),
}));
vi.mock("../../../Artifacts/versionPicture", () => ({ versionPicture: () => Promise.resolve(undefined) }));
vi.mock("../openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../LinkPreviewFetcher", async () => {
    const { writable } = await import("svelte/store");
    return { fetchWebPreview: vi.fn(), fetchYoutubePreview: vi.fn(), playingChatVideoStore: writable(undefined) };
});

vi.mock("../../Components/Room/DirectChat/DirectPartnerStore", () => ({ DIRECT_PARTNER_CONTEXT: "partner" }));

vi.mock("../../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.example" }));
vi.mock("../../../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "token" } }));

vi.mock("../../../Stores/UserInputStore", async () => {
    const { writable } = await import("svelte/store");
    return { lightboxOpenStore: writable(false) };
});
vi.mock("../../Components/Room/MessageActions/availableActions", () => ({ saveMessageFiles: vi.fn() }));

const orbit = vi.hoisted(() => ({
    signedIn: true,
    adminOrigin: "https://orbit.example",
    getRoomCard: vi.fn(),
    getLiveView: vi.fn(),
    accountChanged: () => {},
    onIdentityChange(listener: () => void) {
        this.accountChanged = listener;
        return () => {};
    },
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: orbit }));

const game = vi.hoisted(() => ({
    goToRoom: vi.fn(),
    goToSpotInRoom: vi.fn(() => true),
    roomUrl: undefined as unknown as (url: string) => void,
    peers: undefined as unknown as { set: (boxes: unknown[]) => void },
}));
vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: { getCurrentGameScene: () => ({ goToRoom: game.goToRoom, goToSpotInRoom: game.goToSpotInRoom }) },
}));
vi.mock("../../../Stores/GameSceneStore", async () => {
    const { writable } = await import("svelte/store");
    const room = { mapStorageUrl: new URL("https://storage.example") };
    const scene = writable({ roomUrl: "http://localhost:3000/@/u/w/lobby", room });
    game.roomUrl = (roomUrl) => scene.set({ roomUrl, room });
    return { gameSceneStore: scene, gameSceneIsLoadedStore: writable(true) };
});
vi.mock("../../../Stores/LoaderStore", async () => {
    const { writable } = await import("svelte/store");
    return { loaderVisibleStore: writable(false) };
});
vi.mock("../../../Stores/IsStreamingStore", async () => {
    const { writable } = await import("svelte/store");
    return { isLiveStreamingStore: writable(false) };
});
vi.mock("../../../Stores/MediaStore", async () => {
    const { writable } = await import("svelte/store");
    return { inJitsiStore: writable(false), inBbbStore: writable(false) };
});
vi.mock("../../../Stores/PeerStore", async () => {
    const { writable } = await import("svelte/store");
    const peers = writable<unknown[]>([]);
    game.peers = peers;
    return { videoStreamElementsStore: peers };
});
vi.mock("../../ChatSheetStore", async () => {
    const { writable } = await import("svelte/store");
    return { chatSheetLayoutStore: writable(true), chatSheetSnapStore: writable("half") };
});
const maps = vi.hoisted(() => ({ roomMapPicture: vi.fn() }));
vi.mock("../roomMapPicture", () => maps);
vi.mock("../../../Components/Woka/WokaImage.svelte", () => import("./EmptyWoka.svelte"));
vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: { login: vi.fn() } }));
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const words = (path: string): unknown =>
        new Proxy(() => undefined, {
            get: (_target, key) => words(path ? `${path}.${String(key)}` : String(key)),
            apply: (_target, _this, args: unknown[]) =>
                args[0] ? `${path} ${Object.values(args[0] as object).join(" ")}` : path,
        });
    const LL = readable(words(""));
    return { LL, default: LL };
});

import { get } from "svelte/store";
import { chatSheetSnapStore } from "../../ChatSheetStore";
import LinkPreview from "../LinkPreview.svelte";
import { fetchWebPreview } from "../LinkPreviewFetcher";
import { forgetRoomCardAnswers } from "../roomCardData";

const ROOM = `${window.location.origin}/@/u/w/diwaniya`;
const open = { status: "open", room: { id: "r1", name: "Diwaniya" }, world: { name: "BAWES World" } };
const omar = { uuid: "omar", name: "Omar", woka: ["https://files.example/a.png"], you: false, friend: false };

describe("a room link in chat", () => {
    let target: HTMLElement;
    let card: LinkPreview | undefined;

    beforeEach(() => {
        forgetRoomCardAnswers();
        orbit.getRoomCard.mockReset().mockResolvedValue(open);
        orbit.getLiveView
            .mockReset()
            .mockResolvedValue({ available: true, places: [{ roomId: "r1", count: 1, people: [omar] }] });
        maps.roomMapPicture.mockReset().mockResolvedValue(undefined);
        game.goToRoom.mockReset();
        game.goToSpotInRoom.mockClear();
        game.peers.set([]);
        chatSheetSnapStore.set("half");
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        card?.$destroy();
        card = undefined;
        target.remove();
    });

    // Orbit's answer and the live view arrive over a few turns
    async function settle() {
        await new Promise<void>((resolve) => {
            setTimeout(() => {
                setTimeout(() => {
                    resolve();
                }, 0);
            }, 0);
        });
        await tick();
    }
    async function show(props: Record<string, unknown> = {}) {
        card = new LinkPreview({ target, props: { body: ROOM, linkHidden: true, ...props } });
        await settle();
    }
    const find = (testId: string) => target.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    const click = async (testId: string) => {
        find(testId)?.click();
        await tick();
    };

    it("shows the room and who is there, and looks no page up", async () => {
        await show();
        expect(find("roomCard")?.textContent).toContain("Diwaniya");
        expect(find("roomCard")?.textContent).toContain("BAWES World");
        expect(find("roomCardPeople")?.textContent).toContain("Omar");
        expect(fetchWebPreview).not.toHaveBeenCalled();
    });

    it("keeps one count on the fallback scene when there is no picture or visible avatar", async () => {
        orbit.getLiveView.mockResolvedValue({ available: true, places: [{ roomId: "r1", count: 3, people: [] }] });
        await show();
        expect(find("roomCardDoor")).not.toBeNull();
        expect(target.querySelectorAll("[data-testid='roomCardCount']")).toHaveLength(1);
        expect(find("roomCardCount")?.textContent).toContain("hereNow 3");
        expect(find("roomCardPeople")).toBeNull();
    });

    it("keeps one count and the names when the picture fails and nobody has an avatar", async () => {
        orbit.getRoomCard.mockResolvedValue({ ...open, pictureUrl: "https://files.example/room.png" });
        orbit.getLiveView.mockResolvedValue({
            available: true,
            places: [{ roomId: "r1", count: 1, people: [{ ...omar, woka: [] }] }],
        });
        await show();
        expect(find("roomCardCount")?.textContent).toContain("hereNow 1");
        target.querySelector(".room-card-picture")?.dispatchEvent(new Event("error"));
        await tick();
        expect(find("roomCardDoor")).not.toBeNull();
        expect(target.querySelectorAll("[data-testid='roomCardCount']")).toHaveLength(1);
        expect(find("roomCardCount")?.textContent).toContain("hereNow 1");
        expect(find("roomCardPeople")?.textContent).toContain("Omar");
    });

    it("leaves an empty room to its nobody line", async () => {
        orbit.getLiveView.mockResolvedValue({ available: true, places: [] });
        await show();
        expect(find("roomCardCount")).toBeNull();
        expect(find("roomCardPeople")?.textContent).toContain("nobody");
    });

    it("keeps its top whether people are there or not, with a door where there is no picture", async () => {
        await show();
        expect(find("roomCardScene")).not.toBeNull();
        expect(find("roomCardDoor")).not.toBeNull();
        card?.$destroy();
        orbit.getLiveView.mockResolvedValue({ available: true, places: [] });
        await show();
        expect(find("roomCardPeople")?.textContent).toContain("nobody");
        expect(find("roomCardScene")).not.toBeNull();
        expect(find("roomCardDoor")).not.toBeNull();
    });

    it("draws the picture from the room's map when nobody made one", async () => {
        const mapUrl = "https://storage.example/play/u/w/diwaniya.wam";
        orbit.getRoomCard.mockResolvedValue({ ...open, mapUrl });
        maps.roomMapPicture.mockResolvedValue("data:image/jpeg;base64,AAAA");
        await show();
        expect(maps.roomMapPicture).toHaveBeenCalledWith(mapUrl, new URL("https://storage.example"));
        expect(find("roomCardPicture")?.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA");
        expect(find("roomCardDoor")).toBeNull();
    });

    it("shows the picture somebody made first, and draws one when that does not load", async () => {
        const pictureUrl = "https://files.example/p.png";
        orbit.getRoomCard.mockResolvedValue({ ...open, pictureUrl, mapUrl: "https://storage.example/a/u/w/d.wam" });
        maps.roomMapPicture.mockResolvedValue("data:image/jpeg;base64,AAAA");
        await show();
        expect(find("roomCardPicture")?.getAttribute("src")).toBe(pictureUrl);
        expect(maps.roomMapPicture).not.toHaveBeenCalled();
        find("roomCardPicture")?.dispatchEvent(new Event("error"));
        await settle();
        expect(find("roomCardPicture")?.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA");
    });

    it("moves there on Visit, lowering the phone's chat", async () => {
        await show();
        await click("roomCardVisit");
        expect(game.goToRoom).toHaveBeenCalledWith(ROOM);
        expect(get(chatSheetSnapStore)).toBe("peek");
    });

    it("asks first while in a conversation", async () => {
        game.peers.set([{ spaceUser: { name: "Lina" } }]);
        await show();
        await click("roomCardVisit");
        expect(game.goToRoom).not.toHaveBeenCalled();
        expect(target.textContent).toContain("Lina");
        await click("roomCardStay");
        expect(game.goToRoom).not.toHaveBeenCalled();
        await click("roomCardVisit");
        await click("roomCardLeave");
        expect(game.goToRoom).toHaveBeenCalledWith(ROOM);
    });

    it("gives nothing away about a room the reader can't open", async () => {
        orbit.getRoomCard.mockResolvedValue({ status: "unavailable" });
        await show();
        expect(find("roomCardClosed")?.textContent).toContain("lockedTitle");
        expect(find("roomCardVisit")).toBeNull();
        expect(orbit.getLiveView).not.toHaveBeenCalled();
    });

    it("asks a guest to sign in", async () => {
        orbit.getRoomCard.mockResolvedValue({ status: "sign_in" });
        await show();
        expect(find("roomCardSignIn")).not.toBeNull();
    });

    it("keeps the link when Orbit doesn't answer, and opens it in this window", async () => {
        orbit.getRoomCard.mockResolvedValue(undefined);
        await show();
        expect(find("roomCardFallback")?.textContent?.trim()).toBe(ROOM);
        await click("roomCardFallback");
        expect(game.goToRoom).toHaveBeenCalledWith(ROOM);
    });

    it("forgets the last account's room when the account changes", async () => {
        await show();
        orbit.getRoomCard.mockResolvedValue({ status: "unavailable" });
        orbit.accountChanged();
        await settle();
        expect(find("roomCard")).toBeNull();
        expect(find("roomCardClosed")).not.toBeNull();
    });

    it("still takes you to a spot in the room you are in", async () => {
        const lobby = `${window.location.origin}/@/u/w/lobby`;
        game.roomUrl(lobby);
        await show({ body: lobby });
        expect(find("roomCardHere")).not.toBeNull();
        card?.$destroy();
        await show({ body: `${lobby}#start&moveTo=320,480` });
        await click("roomCardVisit");
        expect(game.goToSpotInRoom).toHaveBeenCalledWith(`${lobby}#start&moveTo=320,480`);
        expect(game.goToRoom).not.toHaveBeenCalled();
        game.roomUrl("http://localhost:3000/@/u/w/lobby");
    });

    it("draws no second card for the room a Brick's reply already carries", async () => {
        await show({ cardedRoomUrl: ROOM });
        expect(target.textContent?.trim()).toBe("");
        expect(orbit.getRoomCard).not.toHaveBeenCalled();
    });

    it("still draws a spot in that room, which the Brick's card does not take you to", async () => {
        await show({ body: `${ROOM}#start&moveTo=320,480`, cardedRoomUrl: ROOM });
        expect(find("roomCardVisit")).not.toBeNull();
    });
});
