import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

const game = vi.hoisted(() => ({
    getSharedApps: vi.fn<(botId: string) => Promise<unknown>>(),
    setSharedApp: vi.fn<(botId: string, connectionId: string, change: unknown) => Promise<string>>(),
    getAppCatalog: vi.fn(() => Promise.resolve({ apps: [] })),
    getAppDirectory: vi.fn<() => Promise<unknown>>(),
    createBotMcpServer: vi.fn(),
}));
const ownChat = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../BrickChat", () => ({ makeSureOfBrickChat: ownChat }));
// The tests run Svelte's server build, where onMount does nothing
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { isInitialized: () => true, ...game },
}));
vi.mock("../../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    return { mobileLayoutStore: store.writable(true) };
});

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import MapApps from "../MapApps.svelte";
import { parseMapShares, whoLine, type SharedApp } from "../MapShare";

const answer = {
    bot: { id: "map", name: "Greeter", room: "Headquarters" },
    roles: [
        { id: "r-staff", key: "staff", name: "Staff" },
        { id: "r-member", key: "member", name: "Member" },
    ],
    shares: [],
    mine: [{ connectionId: "c-gmail", name: "Gmail", source: "ready_made", catalogKey: "gmail" }],
};
const directory = {
    total: 2,
    apps: [
        { key: "gmail", name: "Gmail", connect: "signIn", connectionId: "c-gmail" },
        { key: "canva", name: "Canva", connect: "signIn", connectionId: null },
    ],
    nextCursor: null,
};

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
    await tick();
}
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const byId = (id: string) => all(id)[0] ?? null;
const words = (element: HTMLElement | null) => element?.textContent?.replace(/\s+/g, " ").trim() ?? "";
async function click(element: HTMLElement | null): Promise<void> {
    element?.click();
    await settle();
}

describe("Apps a map Brick owner lets it use", () => {
    let target: HTMLElement;
    let screen: { $destroy: () => void } | undefined;
    const onClose = vi.fn();
    const onDone = vi.fn();

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(async () => {
        vi.clearAllMocks();
        game.getSharedApps.mockResolvedValue(answer);
        game.getAppDirectory.mockResolvedValue(directory);
        game.setSharedApp.mockResolvedValue("grant-1");
        target = document.createElement("div");
        document.body.appendChild(target);
        screen = new MapApps({ target, props: { botId: "map", onClose, onDone } });
        await settle();
    });
    afterEach(() => {
        screen?.$destroy();
        screen = undefined;
        target.remove();
        document.body.innerHTML = "";
    });

    it("lists the person's connected Apps with Add, and only the others with Sign in", () => {
        expect(all("map-your-app").map((row) => words(row))).toEqual([expect.stringContaining("Gmail")]);
        expect(words(byId("map-your-app"))).toContain("Your account");
        expect(all("map-app-row")).toHaveLength(1);
        expect(words(byId("map-app-row"))).toContain("Canva");
        expect(words(byId("map-app-row"))).toContain("Sign in");
    });

    it("gives the Brick nothing until the person chooses, and starts as narrow as it can", async () => {
        await click(byId("map-your-app-add"));
        expect(words(byId("map-share-sheet"))).toContain("Let Greeter use your Gmail?");
        expect(words(byId("map-share-sheet"))).toContain("“Ask” asks you, not the person talking.");
        expect(game.setSharedApp).not.toHaveBeenCalled();
        await click(byId("map-share-save"));
        expect(game.setSharedApp).toHaveBeenCalledWith("map", "c-gmail", {
            audience: "onlyMe",
            roleIds: [],
            settings: {
                lookUp: "asksFirst",
                make: "asksFirst",
                change: "asksFirst",
                deleteSend: "asksFirst",
                payDelete: "asksFirst",
            },
        });
        expect(onDone).toHaveBeenCalledWith("grant-1");
    });

    it("says so when the person's own Apps could not be read, and reads them again on Try again", async () => {
        screen?.$destroy();
        target.innerHTML = "";
        game.getSharedApps.mockRejectedValueOnce(new Error("no"));
        screen = new MapApps({ target, props: { botId: "map", onClose, onDone } });
        await settle();
        expect(words(byId("map-app-directory"))).toContain("Couldn't load your apps.");
        expect(all("map-your-app")).toHaveLength(0);
        await click([...document.querySelectorAll("button")].find((button) => words(button) === "Try again") ?? null);
        expect(all("map-your-app")).toHaveLength(1);
        expect(words(byId("map-app-directory"))).not.toContain("Couldn't load your apps.");
    });

    it("saves the chosen roles and what the Brick may do", async () => {
        await click(byId("map-your-app-add"));
        await click(byId("map-share-roles"));
        // No role ticked yet: there is nothing to save
        expect((byId("map-share-save") as HTMLButtonElement).disabled).toBe(true);
        await click(all("map-share-role")[0]);
        await click(byId("map-share-lookUp-do"));
        await click(byId("map-share-deleteSend-off"));
        // Paying and deleting for good is never "Always": a tap, or never
        expect(byId("map-share-payDelete-do")).toBeNull();
        await click(byId("map-share-payDelete-off"));
        await click(byId("map-share-save"));
        expect(game.setSharedApp).toHaveBeenCalledWith("map", "c-gmail", {
            audience: "roles",
            roleIds: ["r-staff"],
            settings: {
                lookUp: "rightAway",
                make: "asksFirst",
                change: "asksFirst",
                deleteSend: "off",
                payDelete: "off",
            },
        });
    });

    it("sets up the owner's chat by what was saved, also when the choice was moved while Orbit answered", async () => {
        let answered: (serverId: string) => void = () => undefined;
        game.setSharedApp.mockImplementationOnce(
            () =>
                new Promise<string>((resolve) => {
                    answered = resolve;
                })
        );
        await click(byId("map-your-app-add"));
        await click(byId("map-share-everyone"));
        await click(byId("map-share-save"));
        await click(byId("map-share-only-me"));
        answered("grant-1");
        await settle();
        await vi.waitFor(() => expect(ownChat).toHaveBeenCalledWith("map"));
    });

    it("cannot be backed out of while it saves: Cancel, Close, Escape and the dimmed page wait for the answer", async () => {
        let refuse: (error: Error) => void = () => undefined;
        game.setSharedApp.mockImplementationOnce(
            () =>
                new Promise<string>((_, reject) => {
                    refuse = reject;
                })
        );
        await click(byId("map-your-app-add"));
        await click(byId("map-share-save"));
        expect(words(byId("map-share-save"))).toBe("Saving…");
        // Who and what stay as they were sent
        for (const id of [
            "map-share-everyone",
            "map-share-only-me",
            "map-share-change-ask",
            "map-share-payDelete-off",
        ]) {
            expect(byId(id)?.matches(":disabled")).toBe(true);
        }
        expect((byId("map-share-cancel") as HTMLButtonElement).disabled).toBe(true);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await click(byId("map-share-sheet")?.closest(".sh-scrim") ?? null);
        await click(document.querySelector<HTMLElement>(`[data-testid="map-share-sheet"] [aria-label="Close"]`));
        expect(byId("map-share-sheet")).not.toBeNull();
        refuse(new Error("no"));
        await settle();
        expect(words(byId("map-share-sheet"))).toContain("Could not save this change. Try again.");
        expect(byId("map-share-only-me")?.matches(":disabled")).toBe(false);
        await click(byId("map-share-cancel"));
        expect(byId("map-share-sheet")).toBeNull();
    });

    it("says so and stays open when Orbit refuses", async () => {
        game.setSharedApp.mockRejectedValueOnce(new Error("no"));
        await click(byId("map-your-app-add"));
        await click(byId("map-share-save"));
        expect(words(byId("map-share-sheet"))).toContain("Could not save this change. Try again.");
        expect(onDone).not.toHaveBeenCalled();
    });
});

describe("who may use a shared App, in words", () => {
    const roles = [{ id: "r-staff", name: "Staff" }];
    const says = {
        everyone: () => "Everyone",
        onlyYou: () => "Only you",
        onlyName: ({ name }: { name: string }) => `Only ${name}`,
        onlyOwner: () => "Only its owner",
        onlyRoles: ({ roles }: { roles: string }) => `${roles} only`,
    };
    const share = (change: Partial<SharedApp>): SharedApp => ({
        serverId: "s",
        connectionId: "c",
        name: "Gmail",
        audience: "roles",
        roleIds: ["r-staff"],
        settings: { lookUp: "asksFirst", make: "asksFirst", change: "asksFirst", deleteSend: "asksFirst" },
        mine: true,
        ownerName: "Omar",
        ...change,
    });

    it("names the roles, everyone, or the one person", () => {
        expect(whoLine(share({}), roles, says)).toBe("Staff only");
        expect(whoLine(share({ audience: "everyone" }), roles, says)).toBe("Everyone");
        expect(whoLine(share({ audience: "onlyMe" }), roles, says)).toBe("Only you");
        expect(whoLine(share({ audience: "onlyMe", mine: false }), roles, says)).toBe("Only Omar");
        // A role that is gone lets nobody else in, and the line says that
        expect(whoLine(share({ roleIds: ["gone"] }), roles, says)).toBe("Only you");
        // Another person whose name is not known is never "you"
        expect(whoLine(share({ audience: "onlyMe", mine: false, ownerName: null }), roles, says)).toBe(
            "Only its owner"
        );
    });

    it("reads nothing from an answer that is not the list", () => {
        expect(parseMapShares(undefined)).toBeUndefined();
        expect(parseMapShares({ error: "Not found" })).toBeUndefined();
        expect(
            parseMapShares({ ...answer, shares: [{ serverId: "s", connectionId: "c", audience: "all" }] })?.shares
        ).toEqual([]);
    });
});
