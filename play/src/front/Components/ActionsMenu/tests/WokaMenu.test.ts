import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, readable, writable } from "svelte/store";

// The front reads its configuration from window.env at import time
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
// The tests run Svelte's server build, where onMount does nothing; the card needs the browser one
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../VisitCard/VisitCard.svelte", async () => await import("./Empty.svelte"));
vi.mock("../../Woka/WokaFromUserId.svelte", async () => await import("./Empty.svelte"));
vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: { clickPropertyMapEditor: vi.fn() } }));
vi.mock("../../../Chat/Stores/PeopleCardReturnStore", () => ({ peopleCardReturn: { dismissCard: vi.fn() } }));
vi.mock("../../../../i18n/i18n-svelte", async () => (await import("../../Woka/tests/i18nStub")).i18nStub);
// What the card reads from the running game
const worldUsers = writable<Map<string, { uuid: string; spaceUserId: string; tags: string[]; reactiveUser: unknown }>>(
    new Map()
);
vi.mock("../personCardContext", () => ({ worldUsersStore: () => worldUsers }));
vi.mock("../../../Stores/MediaStore", () => ({ availabilityStatusStore: readable(1) }));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getLocalUser: () => ({ uuid: "me-uuid" }) },
}));
vi.mock("../../../Chat/Stores/FriendsStore", () => ({
    relationshipsStore: readable(new Map()),
    friendsEnabledStore: readable(false),
}));
vi.mock("../../../Chat/Bots/BotStatusStore", () => ({ botStatusCache: { store: () => readable(undefined) } }));
const botInfo = writable<{ loading: boolean; description?: string; emotions?: null }>({ loading: true });
vi.mock("../../../external-modules/bots/botCardInfo", () => ({ botCardInfo: () => botInfo }));

// What a visiting Brick's card reads and does
const bricks = vi.hoisted(() => ({
    hosts: false,
    askBrickToLeave: vi.fn(),
    openBrickChat: vi.fn(() => Promise.resolve({ id: "!brick" })),
    endBrickVisit: vi.fn(),
}));
const myBricks = writable<{ id: string }[] | undefined>([]);
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        hostsThisRoom: () => Promise.resolve(bricks.hosts),
        askBrickToLeave: bricks.askBrickToLeave,
    },
}));
vi.mock("../../../Chat/Bricks/BrickChat", () => ({ openBrickChat: bricks.openBrickChat }));
vi.mock("../../../Chat/Bricks/BrickVisitStore", () => ({ endBrickVisit: bricks.endBrickVisit }));
vi.mock("../../../Chat/Bricks/MyBricksStore", () => ({
    myBricksStore: { subscribe: (run: (value: unknown) => void) => myBricks.subscribe(run) },
    loadMyBricks: () => Promise.resolve(),
}));
vi.mock("../../../Stores/MenuStore", () => ({ userIsConnected: readable(true) }));
vi.mock("../../../Chat/ChatSheetStore", () => ({ chatSheetLayoutStore: readable(false) }));
vi.mock("../../Guide/BrickFace.svelte", async () => await import("./Empty.svelte"));

import { composerStarterStore } from "../../../Chat/Stores/ComposerStarterStore";
import { wokaMenuStore } from "../../../Stores/WokaMenuStore";
import WokaMenu from "../WokaMenu.svelte";
import { settle } from "../../Woka/tests/i18nStub";

describe("WokaMenu: searching for someone far away", () => {
    let target: HTMLElement;
    let component: WokaMenu | undefined;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        component = new WokaMenu({ target });
    });

    afterEach(() => {
        component?.$destroy();
        wokaMenuStore.clear();
        target.remove();
    });

    it("shows their Woka from People while their avatar isn't on your screen yet", async () => {
        wokaMenuStore.initialize("Stitch", -1, "", undefined, false, readable<string | undefined>("/stitch.png"));
        await settle();
        expect(target.querySelector("#woka img")?.getAttribute("src")).toBe("/stitch.png");
    });

    it("leaves the Woka space out when People had no picture for them (as before)", async () => {
        wokaMenuStore.initialize("Stitch", -1, "", undefined);
        await settle();
        expect(target.querySelector("#woka img")).toBeNull();
        expect(target.textContent).toContain("Stitch");
    });
});

describe("WokaMenu: the buttons", () => {
    let target: HTMLElement;
    let component: WokaMenu | undefined;
    const walk = vi.fn();
    const block = vi.fn();

    const tile = (testId: string) => target.querySelector(`[data-testid="${testId}"]`);
    const skeletons = () => target.querySelectorAll(".tile.wait").length;

    function openPlayer() {
        wokaMenuStore.initialize("Sara", 7, "sara-uuid", undefined);
        wokaMenuStore.addAction({ actionName: "Walk to", testId: "walk", priority: 2, callback: walk });
        wokaMenuStore.addAction({
            actionName: "Block or report",
            testId: "block",
            priority: -1,
            overflow: true,
            style: "text-red-500",
            callback: block,
        });
    }

    beforeEach(() => {
        walk.mockClear();
        block.mockClear();
        botInfo.set({ loading: true });
        target = document.createElement("div");
        document.body.appendChild(target);
        component = new WokaMenu({ target });
    });

    afterEach(() => {
        component?.$destroy();
        wokaMenuStore.clear();
        target.remove();
    });

    it("shows the buttons at once when there is nothing to wait for", async () => {
        openPlayer();
        await settle();
        expect(tile("walk")).not.toBeNull();
        expect(tile("wokamenu-more-button")).not.toBeNull();
        expect(skeletons()).toBe(0);
    });

    it("holds every button back, in empty tiles, until the last answer is in", async () => {
        openPlayer();
        wokaMenuStore.expect("sara-uuid", "membership");
        wokaMenuStore.expect("sara-uuid", "bot-message");
        await settle();
        expect(skeletons()).toBe(4);
        expect(tile("walk")).toBeNull();

        wokaMenuStore.addAction({ actionName: "Membership", testId: "membership", priority: -0.1, callback: vi.fn() });
        wokaMenuStore.settle("sara-uuid", "membership");
        await settle();
        // One answer is still missing: nothing shows yet, so nothing can shift when it comes
        expect(skeletons()).toBe(4);
        expect(tile("membership")).toBeNull();

        wokaMenuStore.settle("sara-uuid", "bot-message");
        await settle();
        expect(skeletons()).toBe(0);
        expect(tile("walk")).not.toBeNull();
        expect(tile("membership")).not.toBeNull();
    });

    it("runs an action and closes the card when its tile is pressed", async () => {
        openPlayer();
        await settle();
        (tile("walk") as HTMLButtonElement).click();
        expect(walk).toHaveBeenCalledTimes(1);
        await settle();
        expect(target.querySelector('[data-testid="person-card"]')).toBeNull();
    });

    it("keeps Block or report under More until More is opened", async () => {
        openPlayer();
        await settle();
        expect(tile("block")).toBeNull();
        (tile("wokamenu-more-button") as HTMLButtonElement).click();
        await settle();
        (tile("block") as HTMLButtonElement).click();
        expect(block).toHaveBeenCalledTimes(1);
    });

    it("gives a bot no More and no Block or report", async () => {
        wokaMenuStore.initialize("Attio", 9, "bot-attio", undefined);
        wokaMenuStore.addAction({ actionName: "Walk to", testId: "walk", priority: 2, callback: walk });
        wokaMenuStore.addAction({ actionName: "Block or report", testId: "block", overflow: true, callback: block });
        botInfo.set({ loading: false, description: "Keeps our customer list.", emotions: null });
        await settle();
        expect(tile("walk")).not.toBeNull();
        expect(tile("wokamenu-more-button")).toBeNull();
        expect(tile("block")).toBeNull();
        expect(target.textContent).toContain("Keeps our customer list.");
    });

    it("holds a bot's buttons back until its description and feelings are in", async () => {
        wokaMenuStore.initialize("Attio", 9, "bot-attio", undefined);
        wokaMenuStore.addAction({ actionName: "Walk to", testId: "walk", priority: 2, callback: walk });
        await settle();
        expect(skeletons()).toBe(4);
        expect(tile("walk")).toBeNull();
        botInfo.set({ loading: false, emotions: null });
        await settle();
        expect(skeletons()).toBe(0);
        expect(tile("walk")).not.toBeNull();
    });

    it("says it is you on your own card", async () => {
        wokaMenuStore.initialize("Khalid", 1, "me-uuid", undefined, true);
        await settle();
        expect(target.textContent).toContain('chat.personCard.youSuffix {"status":"chat.status.online"}');
    });
});

describe("WokaMenu: a Brick that walks beside someone (#2005)", () => {
    let target: HTMLElement;
    let component: WokaMenu | undefined;

    function openBrick(tags: string[]) {
        worldUsers.set(
            new Map([
                [
                    "bot-brick",
                    {
                        uuid: "bot-brick",
                        spaceUserId: "space_9",
                        tags,
                        reactiveUser: { availabilityStatus: readable(undefined) },
                    },
                ],
            ])
        );
        wokaMenuStore.initialize("Brick", 9, "bot-brick", undefined);
        botInfo.set({ loading: false, description: "Your everyday helper", emotions: null });
    }

    const row = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    const rows = () =>
        [...target.querySelectorAll("[data-testid^=brickCard]")].map((r) => r.getAttribute("data-testid"));
    const chatAction = vi.fn();
    const walk = vi.fn();

    async function open(tags: string[], { mine = false, host = false } = {}) {
        bricks.hosts = host;
        myBricks.set(mine ? [{ id: "brick" }] : []);
        openBrick(tags);
        wokaMenuStore.addAction({ actionName: "Walk to", testId: "walk", priority: 2, callback: walk });
        wokaMenuStore.addAction({
            actionName: "Message",
            testId: "wokamenu-message-button",
            priority: 1,
            callback: chatAction,
        });
        await settle();
        await settle();
    }

    beforeEach(() => {
        vi.clearAllMocks();
        composerStarterStore.set(undefined);
        target = document.createElement("div");
        document.body.appendChild(target);
        component = new WokaMenu({ target });
    });

    afterEach(() => {
        component?.$destroy();
        wokaMenuStore.clear();
        worldUsers.set(new Map());
        target.remove();
    });

    it("shows its owner rows instead of tiles, then the card's other actions", async () => {
        await open(["bot", "visiting:Khalid"], { mine: true });
        expect(target.textContent).toContain("chat.brick.yourVisiting");
        expect(rows()).toEqual(["brickCardChat", "brickCardTakeMe", "brickCardSendHome"]);
        expect(target.textContent).not.toContain("chat.brick.chatWithLine");
        expect(target.querySelector(".tile")).toBeNull();
        expect(target.textContent).toContain('chat.brick.tellIt {"name":"Brick"}');
        row("walk")?.click();
        expect(walk).toHaveBeenCalledTimes(1);
    });

    it("opens its owner's own chat with the Brick", async () => {
        await open(["bot", "visiting:Khalid"], { mine: true });
        row("brickCardChat")?.click();
        expect(bricks.openBrickChat).toHaveBeenCalledWith("brick");
        expect(chatAction).not.toHaveBeenCalled();
    });

    it("starts the words in that chat for Take me somewhere", async () => {
        await open(["bot", "visiting:Khalid"], { mine: true });
        row("brickCardTakeMe")?.click();
        await settle();
        expect(get(composerStarterStore)).toEqual({ roomId: "!brick", words: "chat.brick.takeMeStart" });
    });

    it("says when it could not be sent home, and closes once it was", async () => {
        await open(["bot", "visiting:Khalid"], { mine: true });
        bricks.endBrickVisit.mockResolvedValueOnce(false);
        row("brickCardSendHome")?.click();
        await settle();
        expect(target.textContent).toContain('chat.brick.sendHomeFailed {"name":"Brick"}');

        bricks.endBrickVisit.mockResolvedValueOnce(true);
        row("brickCardSendHome")?.click();
        await settle();
        expect(bricks.endBrickVisit).toHaveBeenCalledWith("brick");
        expect(target.querySelector('[data-testid="person-card"]')).toBeNull();
    });

    it("offers someone else only the chat", async () => {
        await open(["bot", "visiting:Noor"]);
        expect(target.textContent).toContain('chat.brick.ownersVisiting {"name":"Noor"}');
        expect(rows()).toEqual(["brickCardChat"]);
        expect(row("brickCardChat")?.textContent).toContain("chat.brick.chatWithLine");
        row("brickCardChat")?.click();
        expect(chatAction).toHaveBeenCalledTimes(1);
    });

    it("lets a host ask it to leave, and says when that failed", async () => {
        await open(["bot", "visiting:Noor"], { host: true });
        expect(target.textContent).toContain('chat.brick.ownersVisitingYours {"name":"Noor"}');
        expect(rows()).toEqual(["brickCardChat", "brickCardAskToLeave"]);

        bricks.askBrickToLeave.mockRejectedValueOnce(new Error("down"));
        row("brickCardAskToLeave")?.click();
        await settle();
        expect(target.textContent).toContain('chat.brick.askLeaveFailed {"name":"Brick"}');

        bricks.askBrickToLeave.mockResolvedValueOnce({ left: true });
        row("brickCardAskToLeave")?.click();
        await settle();
        expect(bricks.askBrickToLeave).toHaveBeenCalledWith("brick");
        expect(target.querySelector('[data-testid="person-card"]')).toBeNull();
    });

    it("keeps today's card for a bot that is not visiting", async () => {
        await open(["bot"]);
        expect(rows()).toEqual([]);
        expect(target.querySelector(".tile")).not.toBeNull();
        expect(target.textContent).toContain("chat.botStatus.online");
    });
});
