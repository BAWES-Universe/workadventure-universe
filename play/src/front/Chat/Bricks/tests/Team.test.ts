// @vitest-environment jsdom
import { tick } from "svelte";
import { get, readable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    getBrickPeople: vi.fn(),
    getBrickCandidates: vi.fn(),
    addBrickPeople: vi.fn(),
    changeBrickPart: vi.fn(),
    removeBrickPerson: vi.fn(),
    removeBrickUniverse: vi.fn(),
    leaveBrick: vi.fn(),
    keepBrick: vi.fn(),
    setMyBrickKey: vi.fn(),
    getSharedBrick: vi.fn(),
    changeSharedBrick: vi.fn(),
    reload: vi.fn(),
    canOpenOrbit: vi.fn(() => true),
    openOrbitPage: vi.fn(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../MyBricksStore", () => ({ reloadAfterTeamChange: api.reload }));
vi.mock("../../../external-modules/admin-api/index", () => ({
    canOpenOrbit: api.canOpenOrbit,
    openOrbitPage: api.openOrbitPage,
}));
// The test build of Svelte leaves onMount out: the internal one runs it, as the game does
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
// A WOKA is drawn on a canvas, which this test environment has none of
vi.mock(
    "../../../Components/Input/MemberWoka.svelte",
    async () => await import("../../../external-modules/bots/components/testStub.svelte")
);
// A Brick's look is drawn from the game's pictures, which need a running game
vi.mock(
    "../BrickPicture.svelte",
    async () => await import("../../../external-modules/bots/components/testStub.svelte")
);
vi.mock(
    "../BrickLookPicker.svelte",
    async () => await import("../../../external-modules/bots/components/testStub.svelte")
);
vi.mock("../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    return { mobileLayoutStore: store.writable(true) };
});
vi.mock("../../../Stores/MapEditorStore", async () => {
    const store = await import("svelte/store");
    return { mapEditorVisibilityStore: store.writable(false) };
});

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import PeoplePage from "../Team/PeoplePage.svelte";
import SharedBrickPage from "../Team/SharedBrickPage.svelte";
import { parseTeamLists, someoneElseIn } from "../Team/Team";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const person = (name: string, over: Record<string, unknown> = {}) => ({
    uuid: `u-${name.toLowerCase()}`,
    name,
    characterTextures: [],
    part: "uses",
    holder: false,
    you: false,
    invited: false,
    askedToHold: false,
    ...over,
});
const view = (you: string, people: unknown[], over: Record<string, unknown> = {}) => ({
    brick: { id: BRICK, name: "Social Brick", characterTextureId: null },
    you,
    people,
    teams: [],
    needsSuccessor: false,
    ...over,
});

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

describe("a Brick a team shares: the lists", () => {
    it("reads them strictly: a row with no id or name is left out, and anything unknown only uses it", () => {
        const lists = parseTeamLists({
            shared: [{ id: "a", name: "Social Brick", part: "owns", people: 0 }, { name: "no id" }],
            invites: "nothing",
            former: [{ id: "b" }],
            ownShared: { a: 3, b: -1, c: "4" },
        });
        expect(lists.shared).toEqual([expect.objectContaining({ id: "a", part: "uses", people: 2 })]);
        expect(lists.invites).toEqual([]);
        expect(lists.former).toEqual([]);
        expect([...lists.ownShared]).toEqual([["a", 3]]);
    });
});

describe("a Brick a team shares: its people", () => {
    let target: HTMLElement;
    let page: { $destroy: () => void } | undefined;
    const onLeft = vi.fn();

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    beforeEach(() => {
        // One test reads the page in Arabic
        setLocale("en-US");
        vi.clearAllMocks();
        api.reload.mockResolvedValue(undefined);
        api.getBrickCandidates.mockResolvedValue({
            people: [{ uuid: "u-sara", name: "Sara", friend: true, universe: null, characterTextures: [] }],
            universes: [{ universeId: "uni-1", name: "Sunset Studio" }],
        });
    });

    afterEach(() => {
        page?.$destroy();
        page = undefined;
        document.body.innerHTML = "";
    });

    async function open(answer: unknown) {
        api.getBrickPeople.mockResolvedValue(answer);
        target = document.body.appendChild(document.createElement("div"));
        page = new PeoplePage({
            target,
            props: { brickId: BRICK, brickName: "Social Brick", onBack: vi.fn(), onLeft },
        });
        await settle();
    }

    const all = (testId: string) => [...target.querySelectorAll<HTMLButtonElement>(`[data-testid="${testId}"]`)];
    const byId = (testId: string) => all(testId)[0];
    async function click(testId: string) {
        byId(testId)?.click();
        await settle();
    }

    it("opens straight on Share when only its holder is in it, and adds nobody before Share is tapped", async () => {
        await open(view("holder", [person("Omar", { holder: true, you: true, part: "runs" })]));
        expect(byId("brickShare")).toBeDefined();
        expect(byId("brickShareDone").disabled).toBe(true);
        await click("brickShareAdd");
        expect(api.addBrickPeople).not.toHaveBeenCalled();
        api.addBrickPeople.mockResolvedValue(
            view("holder", [person("Omar", { holder: true, you: true }), person("Sara", { invited: true })])
        );
        await click("brickShareDone");
        expect(api.addBrickPeople).toHaveBeenCalledWith(BRICK, { people: [{ uuid: "u-sara", part: "uses" }] });
    });

    it("holds the picks still while Share is on its way", async () => {
        api.getBrickCandidates.mockResolvedValue({
            people: [
                { uuid: "u-sara", name: "Sara", friend: true, universe: null, characterTextures: [] },
                { uuid: "u-lina", name: "Lina", friend: true, universe: null, characterTextures: [] },
            ],
            universes: [{ universeId: "uni-1", name: "Sunset Studio" }],
        });
        api.addBrickPeople.mockReturnValue(
            new Promise(() => {
                // Never answers: Share stays on its way
            })
        );
        await open(view("holder", [person("Omar", { holder: true, you: true, part: "runs" })]));
        await click("brickShareAdd");
        await click("brickShareDone");
        for (const control of ["brickSharePart", "brickShareAdd", "brickShareEveryone"]) {
            expect(byId(control).disabled).toBe(true);
        }
        expect(target.querySelector<HTMLButtonElement>(".bkt-x")?.disabled).toBe(true);
    });

    it("asks before it removes someone, and removes only on the yes", async () => {
        await open(
            view("runs", [
                person("Adam", { holder: true }),
                person("Omar", { you: true, part: "runs" }),
                person("Lina"),
            ])
        );
        // The holder cannot be changed here, and nobody changes themselves
        expect(all("brickPersonChange")).toHaveLength(1);
        await click("brickPersonChange");
        expect(byId("brickPartAsk").textContent).toContain("Make Lina run it?");
        byId("brickPartAsk").querySelector<HTMLButtonElement>(".bkt-link.bad")?.click();
        await settle();
        expect(api.removeBrickPerson).not.toHaveBeenCalled();
        api.removeBrickPerson.mockResolvedValue(view("runs", [person("Omar", { you: true, part: "runs" })]));
        await click("brickRemoveAskYes");
        expect(api.removeBrickPerson).toHaveBeenCalledWith(BRICK, "u-lina");
    });

    it("holds everything that asks for something else while a change is on its way", async () => {
        api.removeBrickUniverse.mockReturnValue(
            new Promise(() => {
                // Never answers: it stays on its way
            })
        );
        await open(
            view("runs", [person("Adam", { holder: true }), person("Omar", { you: true }), person("Lina")], {
                teams: [{ universeId: "uni-1", name: "Sunset Studio" }],
            })
        );
        await click("brickTeamStop");
        await click("brickTeamAskYes");
        for (const control of ["brickPersonChange", "brickTeamStop", "brickAddPeople", "brickLeave"]) {
            expect(byId(control).disabled).toBe(true);
        }
    });

    it("gives someone who only uses it no way to change anyone or add to it", async () => {
        await open(view("uses", [person("Adam", { holder: true }), person("Omar", { you: true })]));
        expect(byId("brickPersonChange")).toBeUndefined();
        expect(byId("brickAddPeople")).toBeUndefined();
        api.leaveBrick.mockResolvedValue({ ok: true });
        await click("brickLeave");
        await click("brickLeaveAskYes");
        expect(api.leaveBrick).toHaveBeenCalledWith(BRICK, { holder: false });
        expect(onLeft).toHaveBeenCalled();
    });

    it("has a holder ask someone who only uses it, stays until they say yes, and can take that back", async () => {
        const holder = person("Omar", { holder: true, you: true, part: "runs" });
        await open(view("holder", [holder, person("Lina")]));
        await click("brickLeave");
        expect(byId("brickLeaveAskYes").disabled).toBe(true);
        // Only the yes waits for someone to be picked: Stay is there to be tapped
        expect(byId("brickLeaveAskNo").disabled).toBe(false);
        await click("brickLeaveAskNo");
        expect(byId("brickLeaveAsk")).toBeUndefined();
        await click("brickLeave");
        await click("brickLeaveNext");
        expect(byId("brickLeaveAskYes").textContent).toContain("Ask Lina");
        api.leaveBrick.mockResolvedValue({ ok: true, asked: "Lina" });
        api.getBrickPeople.mockResolvedValue(view("holder", [holder, person("Lina", { askedToHold: true })]));
        await click("brickLeaveAskYes");
        expect(api.leaveBrick).toHaveBeenCalledWith(BRICK, { holder: true, handTo: "u-lina", ask: true });
        expect(onLeft).not.toHaveBeenCalled();
        expect(byId("brickHandOverWaiting").textContent).toContain("Waiting for Lina");
        api.keepBrick.mockResolvedValue({ ok: true });
        api.getBrickPeople.mockResolvedValue(view("holder", [holder, person("Lina")]));
        await click("brickKeep");
        expect(api.keepBrick).toHaveBeenCalledWith(BRICK);
        expect(byId("brickHandOverWaiting")).toBeUndefined();
    });

    it("keeps Stay when the only others have not joined yet", async () => {
        await open(view("holder", [person("Omar", { holder: true, you: true }), person("Sara", { invited: true })]));
        await click("brickLeave");
        expect(byId("brickLeaveNobody")).toBeDefined();
        await click("brickLeaveStay");
        expect(byId("brickLeaveNobody")).toBeUndefined();
        expect(api.leaveBrick).not.toHaveBeenCalled();
    });

    it("names who keeps running it and hands it to that person, and shows how it is now when that has changed", async () => {
        await open(view("holder", [person("Omar", { holder: true, you: true }), person("Sara", { part: "runs" })]));
        await click("brickLeave");
        expect(byId("brickLeaveAsk").textContent).toContain("Sara keeps running it");
        api.leaveBrick.mockRejectedValue(Object.assign(new Error("refused"), { code: "changed" }));
        await click("brickLeaveAskYes");
        expect(api.leaveBrick).toHaveBeenCalledWith(BRICK, { holder: true, handTo: "u-sara", ask: false });
        expect(byId("brickLeaveAsk")).toBeUndefined();
        expect(target.textContent).toContain("This changed since you looked");
        expect(onLeft).not.toHaveBeenCalled();
    });

    it("says why a Brick with a computer cannot be handed on, and keeps the person on the page", async () => {
        await open(view("holder", [person("Omar", { holder: true, you: true }), person("Sara", { part: "runs" })]));
        await click("brickLeave");
        api.leaveBrick.mockRejectedValue(Object.assign(new Error("refused"), { code: "has_computer" }));
        await click("brickLeaveAskYes");
        expect(target.textContent).toContain("has a computer");
        expect(onLeft).not.toHaveBeenCalled();
    });

    it("lets someone it is shared with pick which AI key their own chats use", async () => {
        const people = [person("Sara", { holder: true, part: "runs" }), person("Omar", { you: true })];
        const keys = [{ id: "k-deep", name: "My DeepSeek" }];
        const mine = (chosen: string | null) =>
            view("uses", people, { keyLent: true, myKey: { chosen, gone: false, options: keys } });
        await open(mine(null));
        expect(target.textContent).toContain("Your replies use");
        expect(target.textContent).toContain("Your allowance, or Sara's AI key where Sara lent it.");
        const rows = () => all("brickMyKeyRow");
        expect(rows().map((row) => row.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
        expect(rows()[1].textContent).toContain("Your key · My DeepSeek");
        expect(rows()[1].textContent).toContain("its own setting decides what happens");
        // What is in use already is not sent again
        rows()[0].click();
        await settle();
        expect(api.setMyBrickKey).not.toHaveBeenCalled();
        // A tap asks first; Not now sends nothing and leaves the choice as it was
        rows()[1].click();
        await settle();
        expect(target.textContent).toContain("Use your key My DeepSeek with");
        await click("brickMyKeyAskNo");
        expect(api.setMyBrickKey).not.toHaveBeenCalled();
        expect(rows().map((row) => row.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
        api.setMyBrickKey.mockResolvedValue(mine("k-deep"));
        rows()[1].click();
        await settle();
        expect(api.setMyBrickKey).not.toHaveBeenCalled();
        await click("brickMyKeyAskYes");
        expect(api.setMyBrickKey).toHaveBeenCalledTimes(1);
        expect(api.setMyBrickKey).toHaveBeenCalledWith(BRICK, "k-deep");
        expect(rows().map((row) => row.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
        expect(byId("brickMyKeyAdd")).toBeUndefined();
        // Going back to As usual asks too
        api.setMyBrickKey.mockResolvedValue(mine(null));
        rows()[0].click();
        await settle();
        expect(target.textContent).toContain("Stop using your own key with");
        await click("brickMyKeyAskYes");
        expect(api.setMyBrickKey).toHaveBeenLastCalledWith(BRICK, null);
        expect(rows().map((row) => row.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    });

    it("asks in Arabic before a key is used", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        const people = [person("Sara", { holder: true, part: "runs" }), person("Omar", { you: true })];
        const keys = [{ id: "k-deep", name: "My DeepSeek" }];
        await open(view("uses", people, { myKey: { chosen: null, gone: false, options: keys } }));
        all("brickMyKeyRow")[1].click();
        await settle();
        expect(target.textContent).toContain("هل تستخدم مفتاحك My DeepSeek مع");
        expect(byId("brickMyKeyAskYes")?.textContent).toContain("نعم، استخدمه");
    });

    it.each(["unknown_key", "fixed_provider"])(
        "shows how things are now when the key they picked can no longer be used (%s)",
        async (code) => {
            const people = [person("Sara", { holder: true, part: "runs" }), person("Omar", { you: true })];
            const mine = (options: { id: string; name: string }[]) =>
                view("uses", people, { myKey: { chosen: null, gone: false, options } });
            await open(mine([{ id: "k-deep", name: "My DeepSeek" }]));
            // The key was removed on their AI keys page after this page was read
            api.getBrickPeople.mockResolvedValue(mine([]));
            api.setMyBrickKey.mockRejectedValue(Object.assign(new Error("refused"), { code }));
            all("brickMyKeyRow")[1].click();
            await settle();
            await click("brickMyKeyAskYes");
            expect(target.textContent).toContain("This changed since you looked");
            expect(all("brickMyKeyRow")).toHaveLength(1);
            expect(all("brickMyKeyRow")[0].getAttribute("aria-pressed")).toBe("true");
        }
    );

    it("offers to add a key to someone with none, and says when the chosen one is gone", async () => {
        const people = [person("Sara", { holder: true, part: "runs" }), person("Omar", { you: true })];
        await open(view("uses", people, { myKey: { chosen: null, gone: false, options: [] } }));
        expect(target.textContent).toContain("Your allowance.");
        expect(target.textContent).not.toContain("lent");
        await click("brickMyKeyAdd");
        expect(api.openOrbitPage).toHaveBeenCalledWith("/admin/you/ai-keys");
        page?.$destroy();
        document.body.innerHTML = "";
        await open(view("uses", people, { myKey: { chosen: "k-old", gone: true, options: [] } }));
        expect(byId("brickMyKeyGone")).toBeDefined();
        expect(all("brickMyKeyRow").map((row) => row.getAttribute("aria-pressed"))).toEqual(["false"]);
    });

    it("shows no key choice on a Brick they hold", async () => {
        await open(view("holder", [person("Omar", { holder: true, you: true }), person("Sara")], { myKey: null }));
        expect(byId("brickMyKey")).toBeUndefined();
    });
});

describe("a Brick a team shares: its own page", () => {
    let target: HTMLElement;
    let page: { $destroy: () => void } | undefined;
    const settings = (over: Record<string, unknown> = {}) => ({
        brick: { id: BRICK, name: "Social Brick", description: "Plans posts", chatInstructions: "Post at 4.", ...over },
    });

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        api.reload.mockResolvedValue(undefined);
        api.getSharedBrick.mockResolvedValue(settings());
    });
    afterEach(() => {
        page?.$destroy();
        page = undefined;
        document.body.innerHTML = "";
    });

    async function open() {
        target = document.body.appendChild(document.createElement("div"));
        page = new SharedBrickPage({
            target,
            props: {
                brick: parseTeamLists({ shared: [{ id: BRICK, name: "Social Brick", part: "runs" }] }).shared[0],
                onBack: vi.fn(),
                onChat: vi.fn(),
            },
        });
        await settle();
    }
    const field = (id: string) => target.querySelector<HTMLInputElement>(`#${id}`)!;
    function type(id: string, value: string) {
        field(id).value = value;
        field(id).dispatchEvent(new Event("input"));
    }
    const save = () => target.querySelector<HTMLButtonElement>('[data-testid="sharedBrickSave"]')!.click();
    const status = () => target.querySelector('[role="status"]')?.textContent;

    it("reads what the team shares once someone lets them run it, and keeps what they type after", async () => {
        const brick = (part: string) =>
            parseTeamLists({ shared: [{ id: BRICK, name: "Social Brick", part }] }).shared[0];
        target = document.body.appendChild(document.createElement("div"));
        const view = new SharedBrickPage({ target, props: { brick: brick("uses"), onBack: vi.fn(), onChat: vi.fn() } });
        page = view;
        await settle();
        expect(api.getSharedBrick).not.toHaveBeenCalled();
        view.$set({ brick: brick("runs") });
        await settle();
        type("bkt-name", "Social");
        view.$set({ brick: brick("uses") });
        await settle();
        view.$set({ brick: brick("runs") });
        await settle();
        expect(api.getSharedBrick).toHaveBeenCalledTimes(1);
        expect(field("bkt-name").value).toBe("Social");
    });

    it("sends only what was changed, and shows what a teammate saved meanwhile in the rest", async () => {
        await open();
        api.changeSharedBrick.mockResolvedValue(settings({ name: "Social", chatInstructions: "Post at 6." }));
        type("bkt-name", "Social");
        save();
        await settle();
        expect(api.changeSharedBrick).toHaveBeenCalledWith(BRICK, { name: "Social" });
        expect(field("bkt-inst").value).toBe("Post at 6.");
    });

    it("keeps what was typed while a save was on its way", async () => {
        await open();
        let answer: (value: unknown) => void = () => undefined;
        api.changeSharedBrick.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        type("bkt-name", "Social");
        save();
        type("bkt-inst", "Post at 5.");
        answer(settings({ name: "Social" }));
        await settle();
        expect(field("bkt-inst").value).toBe("Post at 5.");
        expect(status()).toBeUndefined();
        api.changeSharedBrick.mockResolvedValue(settings({ name: "Social", chatInstructions: "Post at 5." }));
        save();
        await settle();
        expect(api.changeSharedBrick).toHaveBeenLastCalledWith(BRICK, { chatInstructions: "Post at 5." });
        expect(status()).toBeDefined();
        type("bkt-line", "Plans and posts");
        await settle();
        expect(status()).toBeUndefined();
    });

    it("sends nothing when nothing was changed", async () => {
        await open();
        save();
        await settle();
        expect(api.changeSharedBrick).not.toHaveBeenCalled();
    });
});

describe("a shared Brick's chat with somebody else in it", () => {
    it("is told apart from one with only the person and their Brick", () => {
        const member = (id: string, membership: string) => ({ id, membership: readable(membership) });
        const two = [member("@me", "join"), member("@brick", "join"), member("@gone", "leave")];
        expect(get(someoneElseIn(two, ["@me", "@brick"]))).toBe(false);
        expect(get(someoneElseIn([...two, member("@third", "invite")], ["@me", "@brick"]))).toBe(true);
        expect(get(someoneElseIn([], ["@me", undefined]))).toBe(false);
    });
});
