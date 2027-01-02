// @vitest-environment jsdom
import { get, writable } from "svelte/store";
import { tick } from "svelte";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The game's settings are read from the page when a module loads
vi.hoisted(() => {
    Object.assign(window, { env: {} });
});

const api = vi.hoisted(() => ({
    openTeamChat: vi.fn(),
    getBrickPeople: vi.fn(),
    joinRoom: vi.fn(),
    showRoom: vi.fn(),
    warn: vi.fn(),
    stores: undefined as undefined | { bricks: unknown; team: unknown },
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../MyBricksStore", async () => {
    const store = await import("svelte/store");
    const bricks = store.writable<unknown[]>([]);
    const team = store.writable({ shared: [], teamChats: new Map(), ownShared: new Map(), invites: [], former: [] });
    api.stores = { bricks, team };
    return { myBricksStore: bricks, myTeamBricksStore: team, sharedAsCard: (brick: unknown) => brick };
});
vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: { getChatConnection: () => Promise.resolve({ joinRoom: api.joinRoom }) },
}));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: api.warn } }));
vi.mock("../../Stores/ChatStore", async () => {
    const store = await import("svelte/store");
    return { bricksPageOpenStore: store.writable(true) };
});
vi.mock("../../Utils", () => ({ showRoom: api.showRoom }));
// The test build of Svelte leaves onMount out: the internal one runs it, as the game does
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
// A WOKA is drawn on a canvas, which this test environment has none of
vi.mock(
    "../../Components/TopRow/TopRowAvatar.svelte",
    async () => await import("../../../external-modules/bots/components/testStub.svelte")
);

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { bricksPageOpenStore } from "../../Stores/ChatStore";
import BrickChatTabs from "../Team/BrickChatTabs.svelte";
import { parseTeamLists } from "../Team/Team";
import { cancelTeamChatOpen, openingTeamChat, openTeamChat, teamChatBricks } from "../Team/TeamChatStore";
import TeamChatTitle from "../Team/TeamChatTitle.svelte";
import { isTeamChatInvite } from "../Team/TeamInvite";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const social = {
    id: BRICK,
    name: "Social Brick",
    description: null,
    characterTextureId: null,
    enabled: true,
    isDefault: false,
    hello: null,
    createdAt: "",
};
const ROOM = "!team:matrix.test";

const refused = (code: string) => Object.assign(new Error("refused"), { code });
const stores = () =>
    api.stores as { bricks: ReturnType<typeof writable>; team: ReturnType<typeof writable<Record<string, unknown>>> };

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
}

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stores().bricks.set([]);
    stores().team.set({ shared: [], teamChats: new Map(), ownShared: new Map() });
    bricksPageOpenStore.set(true);
    document.body.innerHTML = "";
});

describe("which rooms are team chats", () => {
    it("reads the rooms Orbit lists, and nothing that is no room", () => {
        const lists = parseTeamLists({ teamChats: { a: ROOM, b: "not a room", c: 4 } });
        expect([...lists.teamChats]).toEqual([["a", ROOM]]);
    });

    it("draws a room Orbit lists as its Brick, only for a Brick the person has", () => {
        stores().team.set({ shared: [social], teamChats: new Map([[BRICK, ROOM]]), ownShared: new Map() });
        expect(get(teamChatBricks).get(ROOM)?.name).toBe("Social Brick");
        stores().team.set({ shared: [], teamChats: new Map([[BRICK, ROOM]]), ownShared: new Map() });
        expect(get(teamChatBricks).size).toBe(0);
    });

    it("joins only a Brick's invitation on the game's own chat server, and never a direct chat", () => {
        const brick = `@bot_${BRICK}:matrix.test`;
        expect(isTeamChatInvite(brick, {}, "matrix.test")).toBe(true);
        expect(isTeamChatInvite(brick, { is_direct: true }, "matrix.test")).toBe(false);
        expect(isTeamChatInvite(`@bot_${BRICK}:evil.example`, {}, "matrix.test")).toBe(false);
        expect(isTeamChatInvite("@sara:matrix.test", {}, "matrix.test")).toBe(false);
        expect(isTeamChatInvite(undefined, {}, "matrix.test")).toBe(false);
    });
});

describe("opening a team chat", () => {
    it("does not show a chat that arrives after another was chosen", async () => {
        let answer!: (value: { roomId: string }) => void;
        api.openTeamChat.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const opening = openTeamChat(BRICK);
        cancelTeamChatOpen();
        expect(get(openingTeamChat)).toBeUndefined();
        answer({ roomId: ROOM });
        await opening;
        expect(api.showRoom).not.toHaveBeenCalled();
    });

    it("lets go of a room opened here once the list names another for the Brick", async () => {
        api.openTeamChat.mockResolvedValue({ roomId: "!old:matrix.test" });
        api.joinRoom.mockResolvedValue({ id: "!old:matrix.test" });
        stores().bricks.set([social]);
        await openTeamChat(BRICK);
        stores().team.set({ shared: [], teamChats: new Map([[BRICK, "!new:matrix.test"]]), ownShared: new Map() });
        expect([...get(teamChatBricks).keys()]).toEqual(["!new:matrix.test"]);
    });

    it("asks for the room, joins it and shows it", async () => {
        const room = { id: ROOM };
        api.openTeamChat.mockResolvedValue({ roomId: ROOM });
        api.joinRoom.mockResolvedValue(room);
        stores().bricks.set([social]);

        await expect(openTeamChat(BRICK)).resolves.toBe(true);

        expect(api.joinRoom).toHaveBeenCalledWith(ROOM);
        expect(api.showRoom).toHaveBeenCalledWith(room);
        expect(get(bricksPageOpenStore)).toBe(false);
        // Known as the Brick's team chat before the list of Bricks is read again
        expect(get(teamChatBricks).get(ROOM)?.name).toBe("Social Brick");
    });

    it("shows the chat asked for last, when another Brick's is still opening", async () => {
        const other = "1b7c1d2e-1111-4222-8333-944455556666";
        let first!: (answer: { roomId: string }) => void;
        api.openTeamChat.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    first = resolve;
                })
        );
        api.openTeamChat.mockResolvedValueOnce({ roomId: "!other:matrix.test" });
        api.joinRoom.mockImplementation((id: string) => Promise.resolve({ id }));

        const early = openTeamChat(BRICK);
        await expect(openTeamChat(other)).resolves.toBe(true);
        first({ roomId: ROOM });
        await expect(early).resolves.toBe(true);

        expect(api.openTeamChat).toHaveBeenCalledTimes(2);
        expect(api.showRoom.mock.calls).toEqual([[{ id: "!other:matrix.test" }]]);
    });

    it("says why when nobody else has joined yet, and stays where it was", async () => {
        api.openTeamChat.mockRejectedValue(refused("not_shared"));

        await expect(openTeamChat(BRICK)).resolves.toBe(false);

        expect(api.warn).toHaveBeenCalledWith("The team chat opens once someone else joins.");
        expect(api.showRoom).not.toHaveBeenCalled();
        expect(get(bricksPageOpenStore)).toBe(true);
    });

    it("says so when it could not be opened", async () => {
        api.openTeamChat.mockRejectedValue(refused("cannot_check"));

        await expect(openTeamChat(BRICK)).resolves.toBe(false);

        expect(api.warn).toHaveBeenCalledWith("Couldn't open the team chat. Try again.");
    });
});

describe("the two chats' tabs and the team chat's header", () => {
    it("shows Just you and Team chat, with the one on screen marked", () => {
        const onTeam = vi.fn();
        new BrickChatTabs({ target: document.body, props: { team: false, onOwn: vi.fn(), onTeam } });
        const own = document.querySelector<HTMLButtonElement>('[data-testid="brickTabOwn"]');
        const team = document.querySelector<HTMLButtonElement>('[data-testid="brickTabTeam"]');
        expect([own?.textContent?.trim(), own?.getAttribute("aria-pressed")]).toEqual(["Just you", "true"]);
        expect([team?.textContent?.trim(), team?.getAttribute("aria-pressed")]).toEqual(["Team chat", "false"]);
        team?.click();
        expect(onTeam).toHaveBeenCalled();
    });

    it("forgets a press let go outside the track, so the next drag starts where it begins", async () => {
        const onTeam = vi.fn();
        const view = new BrickChatTabs({ target: document.body, props: { team: false, onOwn: vi.fn(), onTeam } });
        const track = document.querySelector<HTMLElement>('[data-testid="brickChatTabs"]')!;
        Object.defineProperty(track, "clientWidth", { value: 204 });
        const send = (on: Element, name: string, x: number) =>
            on.dispatchEvent(new MouseEvent(name, { bubbles: true, clientX: x }));
        await tick();
        send(track, "pointerdown", 203);
        send(document.body, "pointerup", 230);
        send(track, "pointerdown", 50);
        send(track, "pointermove", 120);
        send(track, "pointerup", 120);
        expect(onTeam).toHaveBeenCalledTimes(1);
        view.$destroy();
    });

    it.each(["ltr", "rtl"])("slides, cancels and selects the team chat with the shared track in %s", async (dir) => {
        const onOwn = vi.fn();
        const onTeam = vi.fn();
        const view = new BrickChatTabs({ target: document.body, props: { team: false, onOwn, onTeam } });
        const track = document.querySelector<HTMLElement>('[data-testid="brickChatTabs"]')!;
        const before = document.documentElement.getAttribute("dir");
        document.documentElement.dir = dir;
        Object.defineProperty(track, "clientWidth", { value: 320 });
        const send = (name: string, x: number) =>
            track.dispatchEvent(new MouseEvent(name, { bubbles: true, clientX: dir === "rtl" ? 320 - x : x }));
        try {
            send("pointerdown", 40);
            send("pointermove", 210);
            await tick();
            expect(track.classList.contains("dragging")).toBe(true);
            expect(track.style.getPropertyValue("--pill-x")).toBe(dir === "rtl" ? "-158px" : "158px");
            send("pointercancel", 210);
            expect(onTeam).not.toHaveBeenCalled();
            send("pointerdown", 40);
            send("pointermove", 240);
            send("pointerup", 240);
            expect(onTeam).toHaveBeenCalledTimes(1);
            expect(onOwn).not.toHaveBeenCalled();
        } finally {
            if (before === null) document.documentElement.removeAttribute("dir");
            else document.documentElement.setAttribute("dir", before);
            view.$destroy();
        }
    });

    it("names everyone in the room when there are more of them than the Brick has", async () => {
        const person = (name: string) => ({ uuid: name, name, part: "uses", invited: false });
        api.getBrickPeople.mockResolvedValue({ brick: social, you: "uses", people: [person("Adam"), person("Sara")] });
        const member = (name: string, membership = "join") => ({
            id: `@${name.toLowerCase()}:matrix.test`,
            name: writable(name),
            membership: writable(membership),
        });
        const bot = { ...member("Social Brick"), id: `@bot_${BRICK}:matrix.test` };
        const members = [bot, member("Adam"), member("Sara"), member("Omar")];
        new TeamChatTitle({ target: document.body, props: { brick: social, members, onOpen: vi.fn() } });
        await settle();

        expect(document.querySelector('[data-testid="teamChatSees"]')?.textContent).toBe(
            "Adam, Sara, and Omar see this"
        );
        members[3].membership.set("leave");
        // A chat name that differs from the name in the Brick adds nobody while the numbers agree
        members[2].name.set("sara_k");
        await settle();
        expect(document.querySelector('[data-testid="teamChatSees"]')?.textContent).toBe("Adam and Sara see this");
    });

    it("names someone taken out but still in the room when a teammate has left it", async () => {
        const person = (name: string) => ({ uuid: name, name, part: "uses", invited: false });
        api.getBrickPeople.mockResolvedValue({ brick: social, you: "uses", people: [person("Adam"), person("Sara")] });
        const member = (name: string, membership = "join") => ({
            id: `@${name.toLowerCase()}:matrix.test`,
            name: writable(name),
            membership: writable(membership),
        });
        const members = [member("Adam"), member("Sara", "leave"), member("Omar")];
        new TeamChatTitle({ target: document.body, props: { brick: social, members, onOpen: vi.fn() } });
        await settle();

        expect(document.querySelector('[data-testid="teamChatSees"]')?.textContent).toBe(
            "Adam, Sara, and Omar see this"
        );
    });

    it("names everyone who reads it, and not someone only invited", async () => {
        const person = (name: string, invited = false) => ({ uuid: name, name, part: "uses", invited });
        api.getBrickPeople.mockResolvedValue({
            brick: social,
            you: "uses",
            people: [person("Adam"), person("Sara"), person("Omar"), person("Zed", true)],
        });

        const omar = writable("join");
        const members = [{ id: "@omar:matrix.test", name: writable("Omar"), membership: omar }];
        new TeamChatTitle({ target: document.body, props: { brick: social, members, onOpen: vi.fn() } });
        await settle();

        expect(document.querySelector('[data-testid="teamChatSees"]')?.textContent).toBe(
            "Adam, Sara, and Omar see this"
        );

        // Taken out: the same number of people in the room's list, but no longer someone who reads it
        api.getBrickPeople.mockResolvedValue({ brick: social, you: "uses", people: [person("Adam"), person("Sara")] });
        omar.set("leave");
        await settle();
        expect(document.querySelector('[data-testid="teamChatSees"]')?.textContent).toBe("Adam and Sara see this");
    });
});
