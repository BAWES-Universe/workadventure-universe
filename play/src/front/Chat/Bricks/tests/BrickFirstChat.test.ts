import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as Svelte from "svelte";
import { writable } from "svelte/store";
import type { BrickCard } from "../Brick";
import { NAME_MAX } from "../../../external-modules/bots/roomBricksModel";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { i18nObject, locales } from "../../../../i18n/i18n-util";
import { firstChatWelcome, firstChatWords } from "../../../../i18n/brickFirstChat";
import { brickHello, brickStartersCard } from "../BrickHello";
import {
    asksForName,
    cleanFirstName,
    firstApps,
    firstChatBrick,
    firstChatStarters,
    hasComputer,
    hasSentMessage,
    keepShownApps,
    rememberShownApps,
} from "../BrickFirstChat";
import BrickFirstChat from "../BrickFirstChat.svelte";

const deps = vi.hoisted(() => ({
    getBrickAppOffers: vi.fn(),
    changeMyBrick: vi.fn(),
    connectListedApp: vi.fn(),
    getMyApp: vi.fn(),
    letBrickUseApp: vi.fn(),
    signIn: vi.fn(),
    connect: vi.fn(),
    refresh: vi.fn(),
    more: vi.fn(),
    keepFirstChatApps: vi.fn(),
}));

// Vitest loads the server build by default. Trigger the component's client read.
vi.mock("svelte", async (original) => ({
    ...(await original<typeof Svelte>()),
    onMount: (fn: () => void) => fn(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: deps }));
vi.mock("../Apps/ConnectApp", () => ({ connectApp: deps.connect }));
vi.mock("../Apps/Reconnect", () => ({ signInInPopup: deps.signIn }));
vi.mock("../Apps/AppsStore", () => ({ loadMyApps: deps.refresh }));
vi.mock("../Apps/OpenApps", () => ({ openAppsPage: deps.more }));
vi.mock("../Computer/BrickComputerStore", () => ({
    get brickComputers() {
        return computers;
    },
}));
vi.mock("../MyBricksStore", () => ({
    get myBricksStore() {
        return mine;
    },
    changeMyBrick: deps.changeMyBrick,
}));

const card: BrickCard = {
    id: "first",
    name: "Brick",
    description: null,
    isDefault: true,
    enabled: true,
    characterTextureId: "brick-orange",
    createdAt: "",
    hello: null,
};
const mine = writable<BrickCard[]>([]);
const computers = writable(new Map<string, { on: boolean; available: boolean }>());
const app = (key: string, name: string, kind = "listed") => ({
    key,
    name,
    kind,
    connected: false,
    connectionId: null,
    usable: false,
});
const mail = app("mail", "Email");
const schedule = app("dates", "My Calendar", "readyMade");
const notes = app("notes", "My Notes");
const en = firstChatWords("en-US");

beforeAll(() => {
    loadLocale("en-US");
    loadLocale("ar-SA");
});

describe("the first chat, before any message", () => {
    it("keeps the original greeting and only replaces Connect my apps on the owner's first card", () => {
        const original = brickStartersCard(i18nObject("en-US"));
        const changed = firstChatStarters(original, "en-US");
        expect(changed.question?.choices).toEqual(original.question?.choices.filter((choice) => choice.id !== "apps"));
        expect(changed.question?.choices.map((choice) => choice.id)).toEqual(["ideas", "goal", "make"]);
        expect(original.question?.choices).toHaveLength(4);
        expect(brickHello(card.name, i18nObject("en-US"), "Sara", "My own words")).toBe("My own words");
        expect(firstChatWelcome("en-US")).toBeUndefined();
        expect(firstChatWelcome("ar-SA")?.hello("Brick", "ليلى")).toContain("ليلى");
        const ar = firstChatStarters(original, "ar-SA");
        expect(ar.title).toBe("من أين نبدأ؟");
        expect(ar.question?.choices.every((choice) => /[ء-ي]/.test(choice.label))).toBe(true);
    });

    it("only shows an empty owner direct chat and disappears on any message, even when the Brick is still named Brick", () => {
        expect(firstChatBrick(card, true, true, 1, true)).toBe(card);
        expect(firstChatBrick(undefined, true, true, 1, true)).toBeUndefined();
        expect(firstChatBrick(card, false, true, 1, true)).toBeUndefined();
        expect(firstChatBrick(card, true, false, 1, true)).toBeUndefined();
        expect(firstChatBrick(card, true, true, 2, true)).toBeUndefined();
        expect(firstChatBrick(card, true, true, 1, false)).toBeUndefined();
        expect(firstChatBrick({ ...card, enabled: false }, true, true, 1, true)).toBeUndefined();
        expect(firstChatBrick({ ...card, hello: "My first words" }, true, true, 1, true)).toBeUndefined();
        // Another Brick of the owner, with no words of its own yet, is not the one that is asked its name and given Apps here
        expect(firstChatBrick({ ...card, isDefault: false }, true, true, 1, true)).toBeUndefined();
    });

    it("has its own words for every language the game is translated into, English only for one it is not", () => {
        const english = firstChatWords("en-US");
        for (const language of locales.filter((candidate) => candidate !== "en-US")) {
            const words = firstChatWords(language);
            expect(words, language).not.toBe(english);
            for (const key of Object.keys(english) as (keyof typeof english)[]) {
                if (key === "saved") {
                    expect(words.saved("Zed"), `${language} ${key}`).toContain("Zed");
                    expect(words.saved("Zed"), `${language} ${key}`).not.toBe(english.saved("Zed"));
                } else if (key === "names") {
                    expect(words.names, `${language} ${key}`).toHaveLength(english.names.length);
                    expect(words.names, `${language} ${key}`).not.toEqual(english.names);
                } else {
                    expect(words[key], `${language} ${key}`).not.toBe(english[key]);
                }
            }
        }
        expect(firstChatWords("xx-XX")).toBe(english);
        expect(firstChatWords("fr-FR").save).toBe("Enregistrer");
    });

    it("keeps exactly the Apps that were shown, once, and never fails the chat over it", async () => {
        const keep = vi.fn().mockResolvedValue(undefined);
        await keepShownApps("brick-x", keep);
        expect(keep).not.toHaveBeenCalled();
        rememberShownApps("brick-x", ["mail", "dates"]);
        rememberShownApps("brick-y", ["notes"]);
        await keepShownApps("brick-x", keep);
        await keepShownApps("brick-x", keep);
        expect(keep).toHaveBeenCalledExactlyOnceWith("brick-x", ["mail", "dates"]);
        // Nothing shown any more (all connected): nothing is kept
        rememberShownApps("brick-y", []);
        await keepShownApps("brick-y", keep);
        expect(keep).toHaveBeenCalledOnce();
        rememberShownApps("brick-z", ["mail"]);
        await expect(keepShownApps("brick-z", vi.fn().mockRejectedValue(new Error("down")))).resolves.toBeUndefined();
    });

    it("counts only a message of the person's own that the chat server has", () => {
        expect(hasSentMessage([])).toBe(false);
        expect(hasSentMessage([{ isMyMessage: false, id: "$a" }])).toBe(false);
        expect(hasSentMessage([{ isMyMessage: true, id: "~!room:txn" }])).toBe(false);
        expect(
            hasSentMessage([
                { isMyMessage: true, id: "~!room:txn" },
                { isMyMessage: true, id: "$b" },
            ])
        ).toBe(true);
    });

    it("renames only the original default Brick and follows the same clean name and length rules as Orbit", () => {
        expect(asksForName(card)).toBe(true);
        expect(asksForName({ ...card, isDefault: false })).toBe(false);
        expect(asksForName({ ...card, name: "Cloud" })).toBe(false);
        expect(cleanFirstName("  سحابة  ")).toBe("سحابة");
        expect(cleanFirstName(" \t ")).toBeUndefined();
        expect(cleanFirstName("a".repeat(NAME_MAX))).toHaveLength(NAME_MAX);
        expect(cleanFirstName("a".repeat(NAME_MAX + 1))).toBeUndefined();
    });

    it("uses the actual computer state for the owner's own key as well as Universe AI", () => {
        expect(hasComputer()).toBe(false);
        expect(hasComputer({ available: true, on: false })).toBe(false);
        expect(hasComputer({ available: false, on: true })).toBe(false);
        expect(hasComputer({ available: true, on: true })).toBe(true);
    });

    it("prefers real email and calendar offers in either language and falls back to the first two", () => {
        const extra = app("files", "Files");
        const list = (apps: unknown[]) => firstApps({ apps }).rows.map((row) => row.offer.app);
        expect(list([notes, extra, schedule, mail])).toEqual(["mail", "dates"]);
        expect(list([schedule, notes, mail])).toEqual(["mail", "dates"]);
        expect(list([notes, extra, app("new", "New")])).toEqual(["notes", "files"]);
        expect(list([notes, mail])).toEqual(["mail", "notes"]);
        expect(list([notes, app("a", "التقويم"), app("b", "البريد الإلكتروني")])).toEqual(["b", "a"]);
        expect(firstApps({ apps: [notes] }).rows[0].kind).toBe("other");
        expect(firstApps({ apps: [], hasApps: true })).toEqual({ rows: [], hasApps: true });
        expect(firstApps({ apps: [] })).toEqual({ rows: [], hasApps: false });
    });

    it("rejects unverified rows, duplicate offers and Apps already granted to this Brick", () => {
        const invalid = [
            null,
            { ...notes, kind: "key" },
            { ...notes, usable: true },
            { ...notes, connected: true },
            { ...notes, connected: null },
            { ...notes, connected: true, connectionId: " " },
            { ...notes, key: " " },
            { ...notes, name: " " },
            { ...notes, key: null },
            { ...notes, name: null },
            { ...notes, usable: undefined },
        ];
        for (const bad of invalid) expect(firstApps({ apps: [bad] }).rows).toEqual([]);
        expect(firstApps(undefined)).toEqual({ rows: [], hasApps: false });
        expect(firstApps({ apps: [mail, { ...mail, name: "Duplicate" }] }).rows.map((row) => row.offer.name)).toEqual([
            "Email",
        ]);
    });
});

describe("real first chat controls", () => {
    let view: BrickFirstChat;
    let target: HTMLDivElement;
    async function settle() {
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        await tick();
    }
    async function show(brick = card) {
        view = new BrickFirstChat({ target, props: { brick } });
        await settle();
    }
    const button = (name: string) =>
        Array.from(target.querySelectorAll("button")).find((b) => b.textContent?.includes(name))!;
    const text = () => target.textContent;
    beforeEach(() => {
        vi.clearAllMocks();
        setLocale("en-US");
        target = document.createElement("div");
        document.body.append(target);
        mine.set([card]);
        computers.set(new Map([[card.id, { available: true, on: true }]]));
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No external calls"));
        deps.changeMyBrick.mockImplementation((id: string, change: { name: string }) => {
            mine.set([{ ...card, id, name: change.name }]);
            return Promise.resolve(true);
        });
        deps.getBrickAppOffers.mockResolvedValue({ apps: [notes, mail, schedule] });
        deps.connectListedApp.mockResolvedValue("my-mail");
        deps.signIn.mockImplementation(async (make: () => Promise<string>) => {
            await make();
            return "done";
        });
        deps.connect.mockResolvedValue({ status: "connected", appId: "my-calendar" });
        deps.letBrickUseApp.mockResolvedValue(undefined);
        deps.refresh.mockResolvedValue(undefined);
        deps.keepFirstChatApps.mockResolvedValue(undefined);
    });
    afterEach(() => {
        rememberShownApps(card.id, []);
        view?.$destroy();
        target.remove();
        vi.restoreAllMocks();
    });

    it("saves one of three suggestions on this Brick without a chat or model call, then stops asking", async () => {
        await show();
        expect(text()).toContain(en.computer);
        expect(text()).toContain(en.apps);
        expect(text()).toContain(en.ask);
        expect(text()).toContain(en.later);
        expect(en.names).toHaveLength(3);
        expect(new Set(en.names).size).toBe(3);
        for (const name of en.names) expect(button(name)).toBeDefined();
        const pick = button(en.names[1]);
        pick.click();
        pick.click();
        await settle();
        expect(deps.changeMyBrick).toHaveBeenCalledExactlyOnceWith(card.id, { name: en.names[1] });
        expect(text()).toContain(en.saved(en.names[1]));
        expect(text()).not.toContain(en.ask);
        expect(globalThis.fetch).not.toHaveBeenCalled();
        expect(deps.connect).not.toHaveBeenCalled();
        view.$destroy();
        await show({ ...card, name: en.names[1] });
        expect(text()).not.toContain(en.ask);
    });

    it("only accepts a typed name in its own form, without intercepting a chat message", async () => {
        await show();
        button(en.type).click();
        await tick();
        const input = target.querySelector("input")!;
        expect(input.maxLength).toBe(NAME_MAX);
        const submit = target.querySelector<HTMLButtonElement>("button[type=submit]")!;
        expect(submit.disabled).toBe(true);
        input.value = "  Test Cloud  ";
        input.dispatchEvent(new Event("input"));
        await tick();
        submit.click();
        await settle();
        expect(deps.changeMyBrick).toHaveBeenCalledExactlyOnceWith(card.id, { name: "Test Cloud" });
        expect(text()).toContain("Test Cloud it is.");
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("does not confirm a refused request or an answer without the saved card", async () => {
        deps.changeMyBrick.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await show();
        async function tryName(name: string) {
            button(name).click();
            await settle();
            expect(text()).toContain(en.failed);
            expect(text()).not.toContain(en.saved(name));
            expect(text()).toContain(en.ask);
        }
        await tryName(en.names[0]);
        await tryName(en.names[1]);
    });

    it("never starts a change or grant after the owner loses this Brick", async () => {
        await show();
        mine.set([{ ...card, id: "another" }]);
        button(en.names[0]).click();
        button("Email").click();
        await settle();
        expect(deps.changeMyBrick).not.toHaveBeenCalled();
        expect(deps.signIn).not.toHaveBeenCalled();
    });

    it("shows More Apps, no invented offers and no ability claims if reads fail", async () => {
        deps.getBrickAppOffers.mockRejectedValueOnce(new Error("offline"));
        computers.set(new Map());
        await show();
        expect(text()).not.toContain(en.apps);
        expect(text()).not.toContain(en.computer);
        expect(target.querySelectorAll('[data-testid="firstApp"]')).toHaveLength(0);
        button(en.more).click();
        expect(deps.more).toHaveBeenCalledOnce();
    });

    it("uses the same sign-in for listed Apps on tap, then grants only this Brick and removes that row", async () => {
        await show();
        expect(deps.getBrickAppOffers).toHaveBeenCalledExactlyOnceWith(card.id);
        expect(text()).toContain(en.email);
        expect(text()).toContain(en.calendar);
        expect(text()).not.toContain("My Notes");
        const connect = button("Email");
        connect.click();
        connect.click();
        expect(deps.signIn).toHaveBeenCalledOnce();
        expect(deps.connectListedApp).toHaveBeenCalledExactlyOnceWith("mail");
        expect(deps.connect).not.toHaveBeenCalled();
        await settle();
        expect(deps.letBrickUseApp).toHaveBeenCalledExactlyOnceWith("my-mail", card.id);
        expect(deps.refresh).toHaveBeenCalledWith(true);
        expect(button("Email")).toBeUndefined();
        expect(button("My Calendar")).toBeDefined();
    });

    it("keeps the shown Apps as suggested only once the person taps one, never because they were shown", async () => {
        await show();
        expect(button("Email")).toBeDefined();
        expect(deps.keepFirstChatApps).not.toHaveBeenCalled();
        // The chat is closed and opened again while still empty: they are shown again, and still nothing is kept
        view.$destroy();
        await show();
        expect(button("Email")).toBeDefined();
        expect(deps.keepFirstChatApps).not.toHaveBeenCalled();

        button("Email").click();
        await settle();
        expect(deps.keepFirstChatApps).toHaveBeenCalledExactlyOnceWith(card.id, ["mail", "dates"]);
        // The one that is left is not kept a second time when the person goes on
        button("My Calendar").click();
        await settle();
        expect(deps.keepFirstChatApps).toHaveBeenCalledOnce();
    });

    it("keeps the shown Apps as suggested when the person opens More Apps, and the chat still works if that fails", async () => {
        deps.keepFirstChatApps.mockRejectedValueOnce(new Error("Orbit is down"));
        await show();
        button(en.more).click();
        await settle();
        expect(deps.keepFirstChatApps).toHaveBeenCalledExactlyOnceWith(card.id, ["mail", "dates"]);
        expect(deps.more).toHaveBeenCalledOnce();
    });

    it("uses the ready-made path for a calendar and never grants after a cancelled sign-in", async () => {
        deps.connect.mockResolvedValueOnce({ status: "stopped" });
        await show();
        button("My Calendar").click();
        expect(deps.connect).toHaveBeenCalledExactlyOnceWith({
            kind: "readyMade",
            key: "dates",
            name: "My Calendar",
            blurb: "",
            connectionId: null,
        });
        await settle();
        expect(text()).toContain(en.stopped);
        expect(deps.letBrickUseApp).not.toHaveBeenCalled();
        expect(deps.signIn).not.toHaveBeenCalled();
        button("My Calendar").click();
        await settle();
        expect(deps.letBrickUseApp).toHaveBeenCalledExactlyOnceWith("my-calendar", card.id);
    });

    it("offers an already connected App as a grant without a second sign-in", async () => {
        deps.getBrickAppOffers.mockResolvedValue({ apps: [{ ...mail, connected: true, connectionId: "existing" }] });
        await show();
        expect(button(en.allow)).toBeDefined();
        button(en.allow).click();
        await settle();
        expect(deps.letBrickUseApp).toHaveBeenCalledExactlyOnceWith("existing", card.id);
        expect(deps.signIn).not.toHaveBeenCalled();
        expect(deps.connect).not.toHaveBeenCalled();
    });

    it("has Arabic words for both capabilities, the name choices, the rows and saving", async () => {
        setLocale("ar-SA");
        const ar = firstChatWords("ar-SA");
        await show();
        expect(ar.names).toHaveLength(3);
        for (const name of ar.names) expect(button(name)).toBeDefined();
        for (const word of [ar.ask, ar.later, ar.type, ar.email, ar.calendar, ar.computer, ar.apps, ar.more]) {
            expect(word).toMatch(/[ء-ي]/);
            expect(text()).toContain(word);
        }
        button(ar.names[0]).click();
        await settle();
        expect(text()).toContain(ar.saved(ar.names[0]));
    });
});
