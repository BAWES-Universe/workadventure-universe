import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getTemplateLists: vi.fn<() => Promise<unknown>>(),
    getTemplatePreview: vi.fn<(id: string) => Promise<unknown>>(),
    useTemplate: vi.fn<(id: string, name?: string) => Promise<unknown>>(),
    starTemplate: vi.fn<(id: string, on: boolean) => Promise<unknown>>(),
    getMakerTemplate: vi.fn<(id: string) => Promise<unknown>>(),
    lookAtTemplate: vi.fn<(id: string, choices: unknown) => Promise<unknown>>(),
    shareTemplate: vi.fn<(id: string, body: unknown) => Promise<unknown>>(),
    stopSharingTemplate: vi.fn<(id: string) => Promise<unknown>>(),
    getMadeFrom: vi.fn<(id: string) => Promise<unknown>>(),
    takeTemplateUpdate: vi.fn<(id: string, version: number, take: string[]) => Promise<unknown>>(),
    closeModal: vi.fn<() => void>(),
    closeAllModals: vi.fn<() => void>(),
    openModal: vi.fn<(component: unknown, props: Record<string, unknown>) => void>(),
    warn: vi.fn<(message: string) => void>(),
    makeFromTemplate: vi.fn<(id: string, name: string, fromDiscover?: boolean, version?: number) => Promise<unknown>>(),
    openBrickPage: vi.fn<(id: string) => void>(),
    openBrickChat: vi.fn<(id: string) => Promise<void>>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the screens read on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("svelte-modals", () => ({
    closeModal: game.closeModal,
    closeAllModals: game.closeAllModals,
    openModal: game.openModal,
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getTemplateLists: game.getTemplateLists,
        getTemplatePreview: game.getTemplatePreview,
        useTemplate: game.useTemplate,
        starTemplate: game.starTemplate,
        getMakerTemplate: game.getMakerTemplate,
        lookAtTemplate: game.lookAtTemplate,
        shareTemplate: game.shareTemplate,
        stopSharingTemplate: game.stopSharingTemplate,
        getMadeFrom: game.getMadeFrom,
        takeTemplateUpdate: game.takeTemplateUpdate,
    },
}));
vi.mock("../MyBricksStore", () => ({ makeMyBrickFromTemplate: game.makeFromTemplate }));
vi.mock("../BrickChat", () => ({ openBrickChat: game.openBrickChat }));
vi.mock("../Templates/OpenBrick", () => ({ openBrickPage: game.openBrickPage }));
// The pictures are not what these tests are about
vi.mock(
    "../BrickPicture.svelte",
    async () => await import("../../../external-modules/bots/components/testStub.svelte")
);
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BrickMadeFrom from "../Templates/BrickMadeFrom.svelte";
import BrickTemplateGroup from "../Templates/BrickTemplateGroup.svelte";
import TemplateList from "../Templates/TemplateList.svelte";
import TemplateLookSheet from "../Templates/TemplateLookSheet.svelte";
import TemplateSheet from "../Templates/TemplateSheet.svelte";
import TemplateUpdateSheet from "../Templates/TemplateUpdateSheet.svelte";
import { NO_CHOICES, type TemplateUpdate } from "../Templates/Template";
import { setTemplateStar } from "../Templates/Templates";

const card = (id: string, name: string, maker: string, over: Record<string, unknown> = {}) => ({
    id,
    brickId: `src-${id}`,
    name,
    description: "makes songs and jingles",
    look: "brick-violet",
    firstThing: null,
    maker: { name: maker },
    version: 2,
    starred: false,
    mine: false,
    ...over,
});
const APP_NEED = { kind: "app", key: "ace-step", label: "ACE-Step", required: true, ready: false };
const template = (over: Record<string, unknown> = {}) => ({
    ...card("t1", "Melody", "Omar"),
    firstThing: "Make a 30-second jingle for my shop",
    instructions: "You are Melody, a music companion.",
    needs: [APP_NEED],
    setupRequired: true,
    routines: [
        {
            kind: "reminder",
            words: "Remind me every Friday",
            condition: null,
            cadence: { type: "daily", time: "09:00", days: [5] },
        },
    ],
    staysWithOriginal: ["memory", "chats"],
    ...over,
});
const look = (over: Record<string, unknown> = {}) => ({
    name: "Music Brick",
    description: "Jingles",
    look: "brick-teal",
    instructions: "You are Music Brick.",
    firstThing: "Make a jingle",
    needs: [{ kind: "app", key: "ace-step", label: "ACE-Step", required: true }],
    routines: [],
    audience: "everyone",
    neverCarried: [],
    findings: [],
    blocked: false,
    contentHash: "h",
    token: "tok",
    ...over,
});
const maker = (over: Record<string, unknown> = {}) => ({
    shared: false,
    stopped: false,
    audience: null,
    version: null,
    sharedAt: null,
    madeFrom: 0,
    hasChanges: false,
    choices: { leaveOutLook: false, routines: [], optionalNeeds: [] },
    routineChoices: [],
    latest: null,
    ...over,
});
const madeFrom = (over: Record<string, unknown> = {}) => ({
    madeFrom: { templateName: "Music companion", maker: { name: "Omar" }, version: 1, shared: true },
    setup: { needs: [APP_NEED], setupRequired: true, routinesOff: 0 },
    update: null,
    ...over,
});
const UPDATE = {
    version: 2,
    changes: [
        { field: "instructions", mine: "You are Beat.", theirs: "You are a music companion." },
        { field: "firstThing", mine: "Make a jingle", theirs: "Make a 30-second jingle" },
    ],
    needs: [],
};

// The same, as the game reads it
const READ_UPDATE: TemplateUpdate = {
    ...UPDATE,
    changes: UPDATE.changes.map((change) => ({ ...change, field: change.field as "instructions", routines: [] })),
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

describe("Brick templates, the game half (#2008)", () => {
    let target: HTMLElement;
    let part: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.openBrickChat.mockResolvedValue(undefined);
        game.starTemplate.mockResolvedValue({ starred: true });
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        part?.$destroy();
        part = undefined;
        target.remove();
    });

    const byId = <T extends HTMLElement = HTMLElement>(id: string) => target.querySelector<T>(`[data-testid="${id}"]`);
    const all = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const click = async (id: string) => {
        byId(id)?.click();
        await settle();
    };

    describe("the look before creating", () => {
        async function open(props: Record<string, unknown> = {}) {
            part = new TemplateSheet({ target, props: { isOpen: true, templateId: "t1", ...props } });
            await settle();
        }

        it("shows what the new Brick starts with, what stays with the original and what it still needs", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            await open();
            expect(game.getTemplatePreview).toHaveBeenCalledWith("t1");
            expect(byId<HTMLInputElement>("templateName")?.value).toBe("Melody");
            expect(byId("templateStartsLook")).not.toBeNull();
            expect(byId("templateStartsFirst")?.textContent).toContain("Make a 30-second jingle for my shop");
            expect(byId("templateStartsRoutines")?.textContent).toContain("switched off");
            expect(byId("templateStays")).not.toBeNull();
            expect(byId("templateSetup")).not.toBeNull();
            expect(all("templateNeed").map((row) => row.textContent)).toEqual([expect.stringContaining("ACE-Step")]);
        });

        it("shows a guest the listed template and asks them to sign in on Create", async () => {
            const signIn = vi.fn();
            await open({
                discover: { version: 2, guest: { name: "Melody", maker: "Sara", signIn } },
            });
            expect(game.getTemplatePreview).not.toHaveBeenCalled();
            expect(target.textContent).toContain("Melody");
            expect(target.textContent).toContain("Sara");
            expect(byId("templateSignIn")).toBeNull();
            await click("templateCreate");
            expect(signIn).not.toHaveBeenCalled();
            await click("templateSignIn");
            expect(signIn).toHaveBeenCalledOnce();
            expect(game.makeFromTemplate).not.toHaveBeenCalled();
        });

        it("asks Orbit for the public credit when the template was opened from Discover", async () => {
            game.getTemplatePreview.mockResolvedValue({
                template: template({ maker: { name: "Sara" } }),
            });
            game.makeFromTemplate.mockResolvedValue(undefined);
            await open({ discover: { version: 2 } });
            expect(game.getTemplatePreview).toHaveBeenCalledWith("t1", true);
            expect(target.textContent).toContain("Sara");
            expect(target.textContent).not.toContain("Omar");
            byId("templateCreate")?.click();
            await settle();
            byId("templateCreate")
                ?.closest("form")
                ?.dispatchEvent(new Event("submit", { cancelable: true }));
            await settle();
            expect(game.makeFromTemplate).toHaveBeenCalledWith("t1", "Melody", true, 2);
        });

        it("lets the instructions be read on the Discover sheet, and offers nothing to read when there are none", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            await open({ discover: { version: 2 } });
            expect(byId("discoverTemplate")).not.toBeNull();
            expect(byId("templateInstructions")).toBeNull();
            expect(byId("templateReadInstructions")?.textContent).toBe("Read instructions");
            expect(byId("templateReadInstructions")?.getAttribute("type")).toBe("button");
            await click("templateReadInstructions");
            expect(byId("templateInstructions")?.textContent).toBe("You are Melody, a music companion.");
            expect(byId("templateReadInstructions")?.getAttribute("aria-expanded")).toBe("true");
            await click("templateReadInstructions");
            expect(byId("templateInstructions")).toBeNull();
            expect(game.makeFromTemplate).not.toHaveBeenCalled();

            part?.$destroy();
            game.getTemplatePreview.mockResolvedValue({ template: template({ instructions: null }) });
            await open({ discover: { version: 2 } });
            expect(byId("discoverTemplate")).not.toBeNull();
            expect(byId("templateReadInstructions")).toBeNull();
        });

        it("shows what the template says now, keeping the typed name, when it changed before Create", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            game.makeFromTemplate.mockRejectedValue(
                Object.assign(new Error("changed"), { status: 409, code: "changed" })
            );
            await open();
            const name = byId<HTMLInputElement>("templateName");
            if (name) {
                name.value = "Beat";
                name.dispatchEvent(new Event("input"));
            }
            await tick();
            game.getTemplatePreview.mockResolvedValue({ template: template({ version: 9 }) });
            await click("templateCreate");
            await settle();
            expect(game.warn).toHaveBeenCalledWith("This template just changed. Look again before you create it.");
            expect(game.getTemplatePreview).toHaveBeenCalledTimes(2);
            expect(byId<HTMLInputElement>("templateName")?.value).toBe("Beat");
            expect(game.closeAllModals).not.toHaveBeenCalled();
            game.makeFromTemplate.mockResolvedValue(undefined);
            await click("templateCreate");
            expect(game.makeFromTemplate).toHaveBeenLastCalledWith("t1", "Beat", false, 9);
        });

        it("says nothing about setup when nothing is missing", async () => {
            game.getTemplatePreview.mockResolvedValue({
                template: template({ needs: [{ ...APP_NEED, ready: true }], setupRequired: false }),
            });
            await open();
            expect(byId("templateSetup")).toBeNull();
        });

        it("keeps the instructions behind a tap", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            await open();
            expect(byId("templateInstructions")).toBeNull();
            await click("templateReadInstructions");
            expect(byId("templateInstructions")?.textContent).toContain("You are Melody");
        });

        it("makes a NEW Brick with the typed name and opens its page when there is something to set up", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            game.makeFromTemplate.mockResolvedValue({
                brick: { id: "n1" },
                used: { view: { setup: { setupRequired: true } }, routinesAdded: 1, routinesLeftOut: 0 },
            });
            await open();
            const name = byId<HTMLInputElement>("templateName");
            if (name) {
                name.value = "Beat";
                name.dispatchEvent(new Event("input"));
            }
            await tick();
            await click("templateCreate");
            expect(game.makeFromTemplate).toHaveBeenCalledWith("t1", "Beat", false, 2);
            expect(game.closeAllModals).toHaveBeenCalled();
            expect(game.openBrickPage).toHaveBeenCalledWith("n1");
            expect(game.openBrickChat).not.toHaveBeenCalled();
        });

        it("still says setup is required when Orbit says so but no named need could be read, and still lets the Brick be made", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template({ needs: [], setupRequired: true }) });
            await open();
            expect(byId("templateSetup")).not.toBeNull();
            expect(all("templateNeed")).toHaveLength(0);
            expect(byId<HTMLButtonElement>("templateCreate")?.disabled).toBe(false);
        });

        it("opens the chat when there is nothing to set up", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template({ needs: [], routines: [] }) });
            game.makeFromTemplate.mockResolvedValue({
                brick: { id: "n2" },
                used: { view: { setup: { setupRequired: false } }, routinesAdded: 0, routinesLeftOut: 0 },
            });
            await open();
            await click("templateCreate");
            expect(game.openBrickChat).toHaveBeenCalledWith("n2");
            expect(game.openBrickPage).not.toHaveBeenCalled();
        });

        it("says so, and keeps the sheet, when the Brick could not be made", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            game.makeFromTemplate.mockResolvedValue(undefined);
            await open();
            await click("templateCreate");
            expect(game.warn).toHaveBeenCalled();
            expect(game.closeAllModals).not.toHaveBeenCalled();
        });

        it("says the kind line with the time, keeps the sheet, when too many new Bricks were made this hour", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            game.makeFromTemplate.mockRejectedValue(
                Object.assign(new Error("limit"), {
                    status: 429,
                    code: "new_bricks_limit",
                    retryAt: new Date(Date.now() + 25 * 60 * 1000).toISOString(),
                })
            );
            await open();
            await click("templateCreate");
            expect(game.warn).toHaveBeenCalledTimes(1);
            expect(game.warn.mock.calls[0][0]).toMatch(/^You've made a lot of Bricks this hour\. Try again at .+\.$/);
            expect(game.closeAllModals).not.toHaveBeenCalled();
        });

        it("keeps a template for later with Star, and puts it back when Orbit refuses", async () => {
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            await open();
            await click("templateStar");
            expect(game.starTemplate).toHaveBeenCalledWith("t1", true);
            game.starTemplate.mockRejectedValue(new Error("offline"));
            await click("templateStar");
            expect(game.warn).toHaveBeenCalled();
        });

        it("says when the template is gone, and offers Try again when it could not be read", async () => {
            game.getTemplatePreview.mockRejectedValueOnce(Object.assign(new Error("nope"), { status: 404 }));
            await open();
            expect(byId("templateGone")).not.toBeNull();
            part?.$destroy();
            game.getTemplatePreview.mockRejectedValueOnce(new Error("offline"));
            await open();
            expect(byId("templateFailed")).not.toBeNull();
            game.getTemplatePreview.mockResolvedValue({ template: template() });
            await click("templateRetry");
            expect(byId("templateStartsLook")).not.toBeNull();
        });
    });

    describe("Start from a template", () => {
        it("lists Starred, Picks and Bricks you've met, and a row opens its look", async () => {
            game.getTemplateLists.mockResolvedValue({
                starred: [card("t1", "Music companion", "Omar", { starred: true })],
                picks: [card("t2", "Shop greeter", "Sara")],
                met: [card("t4", "Welcome Brick", "Sara")],
            });
            part = new TemplateList({ target, props: { isOpen: true } });
            await settle();
            expect(all("templateListSection")).toHaveLength(3);
            expect(all("templateRow")).toHaveLength(3);
            expect(text()).not.toMatch(/Popular|Trending/);
            all("templateRow")[1].click();
            expect(game.openModal).toHaveBeenCalledWith(TemplateSheet, { templateId: "t2" });
        });

        it("reads the list again when a star was saved under the preview, even one saved after the preview closed", async () => {
            game.getTemplateLists.mockResolvedValueOnce({
                starred: [card("t1", "Music companion", "Omar", { starred: true })],
                picks: [],
                met: [],
            });
            part = new TemplateList({ target, props: { isOpen: true } });
            await settle();
            expect(all("templateRow")).toHaveLength(1);
            // Unstarred in the preview that was open over the list; the list stays drawn until the new read comes
            game.getTemplateLists.mockResolvedValue({
                starred: [],
                picks: [card("t1", "Music companion", "Omar")],
                met: [],
            });
            game.starTemplate.mockResolvedValue({ starred: false });
            await expect(setTemplateStar("t1", false)).resolves.toBe(true);
            await settle();
            expect(game.getTemplateLists).toHaveBeenCalledTimes(2);
            expect(all("templateListSection")).toHaveLength(1);
            expect(target.textContent).not.toContain("Starred");
        });

        it("leaves the list as it was when a star could not be saved", async () => {
            game.getTemplateLists.mockResolvedValue({
                starred: [card("t1", "Music companion", "Omar", { starred: true })],
                picks: [],
                met: [],
            });
            part = new TemplateList({ target, props: { isOpen: true } });
            await settle();
            game.starTemplate.mockRejectedValue(new Error("offline"));
            await expect(setTemplateStar("t1", false)).resolves.toBe(false);
            await settle();
            expect(game.getTemplateLists).toHaveBeenCalledTimes(1);
            expect(all("templateRow")).toHaveLength(1);
        });

        it("keeps the list it shows when the read after a star fails", async () => {
            game.getTemplateLists.mockResolvedValueOnce({
                starred: [card("t1", "Music companion", "Omar", { starred: true })],
                picks: [],
                met: [],
            });
            part = new TemplateList({ target, props: { isOpen: true } });
            await settle();
            game.getTemplateLists.mockRejectedValue(new Error("offline"));
            game.starTemplate.mockResolvedValue({ starred: false });
            await setTemplateStar("t1", false);
            await settle();
            expect(byId("templateListFailed")).toBeNull();
            expect(all("templateRow")).toHaveLength(1);
        });

        it("shows the try-again row, not Loading for good, when a star's read fails while the first read is still out", async () => {
            let first: (value: unknown) => void = () => undefined;
            game.getTemplateLists.mockReturnValueOnce(
                new Promise((resolve) => {
                    first = resolve;
                })
            );
            part = new TemplateList({ target, props: { isOpen: true } });
            await settle();
            expect(byId("templateListLoading")).not.toBeNull();
            // A star was saved in a preview while the first read was out; the read it started fails
            game.getTemplateLists.mockRejectedValueOnce(new Error("offline"));
            game.starTemplate.mockResolvedValue({ starred: true });
            await setTemplateStar("t1", true);
            await settle();
            // The first read comes back after, and is not shown: it was passed by the newer one
            first({ starred: [], picks: [card("t2", "Shop greeter", "Sara")], met: [] });
            await settle();
            expect(byId("templateListLoading")).toBeNull();
            expect(byId("templateListFailed")).not.toBeNull();
        });

        it("says it is loading again, and then lists, when Try again is tapped after a read failed", async () => {
            game.getTemplateLists.mockRejectedValueOnce(new Error("offline"));
            part = new TemplateList({ target, props: { isOpen: true } });
            await settle();
            expect(byId("templateListFailed")).not.toBeNull();
            let answer: (value: unknown) => void = () => undefined;
            game.getTemplateLists.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            byId("templateListRetry")?.click();
            await tick();
            expect(byId("templateListLoading")).not.toBeNull();
            answer({ starred: [], picks: [card("t2", "Shop greeter", "Sara")], met: [] });
            await settle();
            expect(all("templateRow")).toHaveLength(1);
        });

        it("says when there is nothing yet, and when it could not be read", async () => {
            game.getTemplateLists.mockResolvedValueOnce({ starred: [], picks: [], met: [] });
            part = new TemplateList({ target, props: { isOpen: true } });
            await settle();
            expect(byId("templateListNone")).not.toBeNull();
            part.$destroy();
            game.getTemplateLists.mockRejectedValueOnce(new Error("offline"));
            part = new TemplateList({ target, props: { isOpen: true } });
            await settle();
            expect(byId("templateListFailed")).not.toBeNull();
        });
    });

    describe("the look before sharing", () => {
        const props = (over: Record<string, unknown> = {}) => ({
            isOpen: true,
            brickId: "b1",
            choices: NO_CHOICES,
            audience: null,
            shared: false,
            onShared: vi.fn(),
            ...over,
        });

        it("shows exactly what goes and shares it with the token it was shown", async () => {
            game.lookAtTemplate.mockResolvedValue({ look: look() });
            game.shareTemplate.mockResolvedValue({ template: maker({ shared: true, version: 1 }) });
            const given = props();
            part = new TemplateLookSheet({ target, props: given });
            await settle();
            expect(byId("templateLookName")).not.toBeNull();
            expect(byId("templateSecret")).toBeNull();
            await click("templateLookShare");
            expect(game.shareTemplate).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(game.shareTemplate.mock.calls[0])).toContain("tok");
            expect(given.onShared).toHaveBeenCalled();
            expect(game.closeModal).toHaveBeenCalled();
        });

        it("shows an example link whole, since that is what goes out", async () => {
            const example = "https://github.com/ace-step/ACE-Step";
            game.lookAtTemplate.mockResolvedValue({
                look: look({
                    needs: [{ kind: "app", key: "link:ace-step", label: "ACE-Step", required: true, example }],
                }),
            });
            part = new TemplateLookSheet({ target, props: props() });
            await settle();
            expect(byId("templateLookExample")?.textContent).toBe(`Example: ${example}`);
        });

        it("blocks Share while something that looks like a secret is in the Brick", async () => {
            game.lookAtTemplate.mockResolvedValue({
                look: look({
                    blocked: true,
                    findings: [{ kind: "secret", where: "instructions", what: "an AI or API key", sample: "sk-abc…" }],
                }),
            });
            part = new TemplateLookSheet({ target, props: props() });
            await settle();
            expect(byId("templateSecret")?.textContent).toContain("API key");
            expect(byId<HTMLButtonElement>("templateLookShare")?.disabled).toBe(true);
            await click("templateLookShare");
            expect(game.shareTemplate).not.toHaveBeenCalled();
        });

        it("says why Share is off when the Brick is blocked and no single finding can be shown", async () => {
            game.lookAtTemplate.mockResolvedValue({ look: look({ blocked: true, findings: [] }) });
            part = new TemplateLookSheet({ target, props: props() });
            await settle();
            expect(byId("templateSecret")).toBeNull();
            expect(byId("templateLookBlocked")?.textContent).toContain("can't be shared as it is");
            expect(byId<HTMLButtonElement>("templateLookShare")?.disabled).toBe(true);
        });

        it("shows when a watch routine would run, with its words", async () => {
            game.lookAtTemplate.mockResolvedValue({
                look: look({
                    routines: [{ kind: "watch", words: "Watch my inbox", condition: "when an invoice arrives" }],
                }),
            });
            part = new TemplateLookSheet({ target, props: props() });
            await settle();
            const row = byId("templateLookRoutine")?.textContent ?? "";
            expect(row).toContain("Watch my inbox");
            expect(row).toContain("when an invoice arrives");
            expect(row).toContain("Arrives switched off");
        });

        it("reads the look again and says it changed when Orbit answers 409", async () => {
            game.lookAtTemplate.mockResolvedValue({ look: look() });
            game.shareTemplate.mockRejectedValue(Object.assign(new Error("changed"), { status: 409, code: "changed" }));
            part = new TemplateLookSheet({ target, props: props() });
            await settle();
            await click("templateLookShare");
            expect(byId("templateLookChanged")).not.toBeNull();
            expect(game.lookAtTemplate).toHaveBeenCalledTimes(2);
            expect(game.closeModal).not.toHaveBeenCalled();
        });

        it("says when the look could not be read", async () => {
            game.lookAtTemplate.mockRejectedValue(new Error("offline"));
            part = new TemplateLookSheet({ target, props: props() });
            await settle();
            expect(byId("templateLookFailed")).not.toBeNull();
        });
    });

    describe("the Template group on a Brick's page", () => {
        async function open() {
            part = new BrickTemplateGroup({
                target,
                props: { brickId: "b1", name: "Beat", open: true, onToggle: () => undefined },
            });
            await settle();
        }

        it("offers Share as a template when it is not shared, with what goes along as plain rows", async () => {
            game.getMakerTemplate.mockResolvedValue({
                template: maker({ latest: null, routineChoices: [] }),
            });
            game.lookAtTemplate.mockResolvedValue({ look: look() });
            await open();
            expect(byId("brickTemplate")).not.toBeNull();
            expect(byId("templateShare")).not.toBeNull();
            expect(byId("templateStop")).toBeNull();
        });

        const OWN = { kind: "app", key: "link:ace-step", label: "ACE-Step", required: true };
        const LINK = "https://github.com/ace-step/ACE-Step";
        const lookFor = (choices: unknown) => {
            const link = (choices as { examples?: Record<string, string> }).examples?.["link:ace-step"];
            const refused = !!link?.includes("key=");
            return {
                look: look({
                    needs: [{ ...OWN, ...(link && !refused ? { example: link } : {}) }],
                    findings: refused
                        ? [{ kind: "secret", where: "example link:ace-step", what: "a link with a key in it" }]
                        : [],
                }),
            };
        };
        const type = async (value: string) => {
            const field = byId<HTMLTextAreaElement>("templateExampleField")!;
            field.value = value;
            field.dispatchEvent(new Event("input"));
            await settle();
        };

        it("adds an example to an app of their own, and keeps nothing that Orbit's check refuses", async () => {
            game.getMakerTemplate.mockResolvedValue({ template: maker() });
            game.lookAtTemplate.mockImplementation((_id, choices) => Promise.resolve(lookFor(choices)));
            await open();
            await click("templateExampleChange");

            await type("http://example.com");
            await click("templateExampleSave");
            expect(byId("templateExampleProblem")?.textContent).toBe("Use a link that starts with https://");

            await type("https://example.com/?key=abc");
            await click("templateExampleSave");
            expect(byId("templateExampleProblem")?.textContent).toContain("Looks like a link with a key in it");
            expect(byId("templateExampleField")).not.toBeNull();

            await type(LINK);
            await click("templateExampleSave");
            expect(byId("templateExampleField")).toBeNull();
            expect(byId("templateRowNeed")?.textContent).toContain("Example: github.com");
            expect(game.lookAtTemplate).toHaveBeenLastCalledWith(
                "b1",
                expect.objectContaining({ examples: { "link:ace-step": LINK } })
            );
        });

        it("offers Publish changes after an example is added to a shared template", async () => {
            game.getMakerTemplate.mockResolvedValue({
                template: maker({ shared: true, version: 1, audience: "everyone" }),
            });
            game.lookAtTemplate.mockImplementation((_id, choices) => Promise.resolve(lookFor(choices)));
            await open();
            expect(byId("templateShareLatest")).toBeNull();
            await click("templateExampleChange");
            await type(LINK);
            await click("templateExampleSave");
            expect(byId("templateShareLatest")).not.toBeNull();
            await click("templateShareLatest");
            expect(game.openModal).toHaveBeenCalledWith(
                TemplateLookSheet,
                expect.objectContaining({
                    choices: expect.objectContaining({ examples: { "link:ace-step": LINK } }),
                })
            );
        });

        it("shows how many Bricks were made from it, and Stop sharing", async () => {
            game.getMakerTemplate.mockResolvedValue({
                template: maker({ shared: true, version: 2, madeFrom: 14, audience: "everyone", latest: look() }),
            });
            game.stopSharingTemplate.mockResolvedValue({ template: maker({ stopped: true }) });
            await open();
            expect(byId("templateShared")?.textContent).toContain("14");
            expect(byId("templateShareLatest")).toBeNull();
            await click("templateStop");
            expect(game.stopSharingTemplate).toHaveBeenCalledWith("b1");
            expect(byId("templateShared")).toBeNull();
        });

        it("keeps the result of Stop sharing when a read that began before it comes back after it", async () => {
            game.getMakerTemplate.mockResolvedValueOnce({
                template: maker({ shared: true, version: 2, madeFrom: 3, latest: look() }),
            });
            game.lookAtTemplate.mockResolvedValue({ look: look() });
            part = new BrickTemplateGroup({
                target,
                props: { brickId: "b1", name: "Beat", open: false, onToggle: () => undefined },
            });
            await settle();
            // The group opens, and its read of the template is slow
            let answerSlow: (value: unknown) => void = () => undefined;
            game.getMakerTemplate.mockReturnValueOnce(
                new Promise((resolve) => {
                    answerSlow = resolve;
                })
            );
            (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set({ open: true });
            await settle();
            game.stopSharingTemplate.mockResolvedValue({ template: maker({ stopped: true }) });
            await click("templateStop");
            expect(byId("templateShared")).toBeNull();
            // The slow read, from before Stop sharing, says it is still shared: it must not bring that back
            answerSlow({ template: maker({ shared: true, version: 2, madeFrom: 3, latest: look() }) });
            await settle();
            expect(byId("templateShared")).toBeNull();
        });

        it("offers Publish changes only when there are some, and says what is published", async () => {
            game.getMakerTemplate.mockResolvedValue({
                template: maker({ shared: true, version: 2, madeFrom: 3, hasChanges: true, latest: look() }),
            });
            await open();
            expect(byId("templateShareLatest")?.textContent).toContain("Publish changes");
            expect(byId("templateUnpublished")?.textContent).toContain("Unpublished changes");
            // Nothing in it talks of a version number
            expect(byId("templateShared")?.textContent).not.toMatch(/version/i);
        });

        it("says Published, with nothing to publish, when the template is up to date", async () => {
            game.getMakerTemplate.mockResolvedValue({
                template: maker({ shared: true, version: 2, madeFrom: 3, hasChanges: false, latest: look() }),
            });
            await open();
            expect(byId("templateShared")?.textContent).toContain("Published");
            expect(byId("templateShareLatest")).toBeNull();
            expect(byId("templateUnpublished")).toBeNull();
            expect(byId("templateUpToDate")).not.toBeNull();
        });

        it("opens the sheet that shows what goes out from Publish changes, and sends nothing from the group itself", async () => {
            game.getMakerTemplate.mockResolvedValue({
                template: maker({ shared: true, version: 2, madeFrom: 3, hasChanges: true, latest: look() }),
            });
            game.lookAtTemplate.mockResolvedValue({ look: look() });
            await open();
            game.openModal.mockClear();
            await click("templateShareLatest");
            // The review sheet is what opens, for this Brick, as an already shared template, with a way back into the group
            expect(game.openModal).toHaveBeenCalledTimes(1);
            expect(game.openModal).toHaveBeenCalledWith(
                TemplateLookSheet,
                expect.objectContaining({ brickId: "b1", shared: true, onShared: expect.any(Function) })
            );
            expect(game.shareTemplate).not.toHaveBeenCalled();
            expect(byId("templateUnpublished")).not.toBeNull();
        });

        it("does not say it needs nothing when what it needs could not be read, and reads it again on Try again", async () => {
            game.getMakerTemplate.mockResolvedValue({ template: maker() });
            game.lookAtTemplate.mockRejectedValueOnce(new Error("offline"));
            await open();
            expect(byId("templateNoNeeds")).toBeNull();
            expect(byId("templateNeedsFailed")).not.toBeNull();
            game.lookAtTemplate.mockResolvedValue({ look: look({ needs: [] }) });
            await click("templateNeedsRetry");
            expect(byId("templateNeedsFailed")).toBeNull();
            expect(byId("templateNoNeeds")).not.toBeNull();
        });

        it("reads the template again when the group opens, so Publish changes shows after an edit", async () => {
            game.getMakerTemplate.mockResolvedValueOnce({
                template: maker({ shared: true, version: 2, madeFrom: 3, hasChanges: false, latest: look() }),
            });
            game.lookAtTemplate.mockResolvedValue({ look: look() });
            part = new BrickTemplateGroup({
                target,
                props: { brickId: "b1", name: "Beat", open: false, onToggle: () => undefined },
            });
            await settle();
            expect(byId("templateShareLatest")).toBeNull();
            game.getMakerTemplate.mockResolvedValue({
                template: maker({ shared: true, version: 2, madeFrom: 3, hasChanges: true, latest: look() }),
            });
            (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set({ open: true });
            await settle();
            expect(byId("templateShareLatest")).not.toBeNull();
        });
    });

    describe("the card at the top of a Brick made from a template", () => {
        const props = (over: Record<string, unknown> = {}) => ({
            brickId: "n1",
            name: "Beat",
            onOpenGroup: vi.fn(),
            onConnect: vi.fn(),
            onAddApp: vi.fn(),
            ...over,
        });

        it("says Setup required with one Connect per missing app, and where it was made from", async () => {
            game.getMadeFrom.mockResolvedValue(madeFrom());
            const given = props();
            part = new BrickMadeFrom({ target, props: given });
            await settle();
            expect(byId("brickSetupRequired")).not.toBeNull();
            expect(byId("brickMadeFromLine")?.textContent).toContain("Music companion");
            expect(byId("brickMadeFromLine")?.textContent).toContain("Omar");
            await click("brickSetupConnect");
            expect(given.onConnect).toHaveBeenCalledWith("ACE-Step");
        });

        const OWN = { kind: "app", key: "link:ace-step", label: "ACE-Step", required: true, ready: false };
        const own = (need: Record<string, unknown>) =>
            madeFrom({ setup: { needs: [{ ...OWN, ...need }], setupRequired: true, routinesOff: 0 } });

        it("opens the maker's example for an app people run themselves, saying the site and who added it", async () => {
            game.getMadeFrom.mockResolvedValue(own({ example: "https://github.com/ace-step/ACE-Step" }));
            const opened = vi.spyOn(window, "open").mockImplementation(() => null);
            const given = props();
            part = new BrickMadeFrom({ target, props: given });
            await settle();
            expect(byId("brickSetupConnect")).toBeNull();
            expect(byId("brickSetupExample")?.textContent).toContain("Open the ACE-Step example");
            expect(byId("brickSetupExampleSite")?.textContent).toBe("Opens github.com, added by Omar");
            await click("brickSetupExample");
            expect(opened).toHaveBeenCalledWith(
                "https://github.com/ace-step/ACE-Step",
                "_blank",
                "noopener,noreferrer"
            );
            await click("brickSetupAddApp");
            expect(given.onAddApp).toHaveBeenCalledWith("ACE-Step");
            opened.mockRestore();
        });

        it("offers only Add your own app without an example, or with a link that may not be opened", async () => {
            for (const example of [undefined, "http://example.com", "javascript:alert(1)", "https://a:b@example.com"]) {
                game.getMadeFrom.mockResolvedValue(own({ example }));
                part = new BrickMadeFrom({ target, props: props() });
                // eslint-disable-next-line no-await-in-loop
                await settle();
                expect(byId("brickSetupExample")).toBeNull();
                expect(byId("brickSetupAddApp")).not.toBeNull();
                part.$destroy();
                part = undefined;
            }
        });

        it("says nothing about setup once everything is connected, and says routines are switched off", async () => {
            game.getMadeFrom.mockResolvedValue(
                madeFrom({ setup: { needs: [{ ...APP_NEED, ready: true }], setupRequired: false, routinesOff: 2 } })
            );
            part = new BrickMadeFrom({ target, props: props() });
            await settle();
            expect(byId("brickSetupRequired")).toBeNull();
            expect(byId("brickRoutinesOff")).not.toBeNull();
        });

        it("shows nothing at all for a Brick that was not made from a template", async () => {
            game.getMadeFrom.mockRejectedValue(Object.assign(new Error("nope"), { status: 404 }));
            part = new BrickMadeFrom({ target, props: props() });
            await settle();
            expect(byId("brickMadeFrom")).toBeNull();
        });

        it("reads the setup again when the page says something changed, so a computer that was given stops being asked for", async () => {
            game.getMadeFrom.mockResolvedValueOnce(madeFrom());
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "computer" }) });
            await settle();
            expect(byId("brickSetupRequired")).not.toBeNull();
            game.getMadeFrom.mockResolvedValue(
                madeFrom({ setup: { needs: [{ ...APP_NEED, ready: true }], setupRequired: false, routinesOff: 0 } })
            );
            (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set({ refreshKey: undefined });
            await settle();
            expect(byId("brickSetupRequired")).toBeNull();
        });

        it("shows the newest read, never an older answer that comes back late", async () => {
            game.getMadeFrom.mockResolvedValueOnce(madeFrom());
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "a" }) });
            await settle();
            expect(byId("brickSetupRequired")).not.toBeNull();
            // The page asks again, and that answer is slow
            let answerSlow: (value: unknown) => void = () => undefined;
            game.getMadeFrom.mockReturnValueOnce(
                new Promise((resolve) => {
                    answerSlow = resolve;
                })
            );
            const set = (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set;
            set.call(part, { refreshKey: "b" });
            await settle();
            // It asks a third time, and that answer is quick: everything is connected
            game.getMadeFrom.mockResolvedValueOnce(
                madeFrom({ setup: { needs: [{ ...APP_NEED, ready: true }], setupRequired: false, routinesOff: 0 } })
            );
            set.call(part, { refreshKey: "c" });
            await settle();
            expect(byId("brickSetupRequired")).toBeNull();
            // The slow, older answer arrives last and must not bring Setup required back
            answerSlow(madeFrom());
            await settle();
            expect(byId("brickSetupRequired")).toBeNull();
        });

        it("reads again when the page changes before the first read came back, so an early answer is not kept", async () => {
            let answerFirst: (value: unknown) => void = () => undefined;
            game.getMadeFrom.mockReturnValueOnce(
                new Promise((resolve) => {
                    answerFirst = resolve;
                })
            );
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "a" }) });
            await settle();
            // A computer was given while the first read was on its way: the second read says everything is connected
            game.getMadeFrom.mockResolvedValue(
                madeFrom({ setup: { needs: [{ ...APP_NEED, ready: true }], setupRequired: false, routinesOff: 0 } })
            );
            (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set({ refreshKey: "b" });
            await settle();
            answerFirst(madeFrom());
            await settle();
            expect(game.getMadeFrom).toHaveBeenCalledTimes(2);
            expect(byId("brickMadeFrom")).not.toBeNull();
            expect(byId("brickSetupRequired")).toBeNull();
        });

        it("reads again after a first read that failed, but not after one that said this Brick has no template", async () => {
            game.getMadeFrom.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 500 }));
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "a" }) });
            await settle();
            expect(byId("brickMadeFrom")).toBeNull();
            game.getMadeFrom.mockResolvedValue(madeFrom());
            const set = (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set;
            set.call(part, { refreshKey: "b" });
            await settle();
            expect(byId("brickMadeFrom")).not.toBeNull();
        });

        it("takes the card away when a later read says the Brick is no longer made from a template, and keeps it when a later read only fails", async () => {
            game.getMadeFrom.mockResolvedValueOnce(madeFrom());
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "a" }) });
            await settle();
            expect(byId("brickMadeFrom")).not.toBeNull();
            const set = (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set;
            // A read that failed says nothing: the card stays
            game.getMadeFrom.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 500 }));
            set.call(part, { refreshKey: "b" });
            await settle();
            expect(byId("brickMadeFrom")).not.toBeNull();
            // Orbit says there is no template for it now: the old card and its update go
            game.getMadeFrom.mockRejectedValueOnce(Object.assign(new Error("nope"), { status: 404 }));
            set.call(part, { refreshKey: "c" });
            await settle();
            expect(byId("brickMadeFrom")).toBeNull();
        });

        it("does not keep asking about a Brick that is not made from a template", async () => {
            game.getMadeFrom.mockRejectedValue(Object.assign(new Error("nope"), { status: 404 }));
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "a" }) });
            await settle();
            (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set({ refreshKey: "b" });
            await settle();
            expect(game.getMadeFrom).toHaveBeenCalledTimes(1);
        });

        it("does not bring a dismissed update back when a read that was out comes back after Keep mine", async () => {
            game.getMadeFrom.mockResolvedValueOnce(madeFrom({ update: UPDATE }));
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "a" }) });
            await settle();
            expect(byId("brickTemplateUpdated")).not.toBeNull();
            // The page asks again, and that answer is slow
            let answerSlow: (value: unknown) => void = () => undefined;
            game.getMadeFrom.mockReturnValueOnce(
                new Promise((resolve) => {
                    answerSlow = resolve;
                })
            );
            (part as unknown as { $set: (props: Record<string, unknown>) => void }).$set({ refreshKey: "b" });
            await settle();
            // The person reviews the update and keeps theirs: the sheet hands back the new state
            await click("brickTemplateReview");
            const given = game.openModal.mock.calls.at(-1)![1] as {
                onDone: (next: unknown, taken?: string[]) => void;
            };
            given.onDone({ ...madeFrom({ update: null }), update: null }, []);
            await settle();
            expect(byId("brickTemplateUpdated")).toBeNull();
            answerSlow(madeFrom({ update: UPDATE }));
            await settle();
            expect(byId("brickTemplateUpdated")).toBeNull();
        });

        it("takes the sheet's answer that this Brick is not made from a template any more as the end of the line, not as no change", async () => {
            game.getMadeFrom.mockResolvedValueOnce(madeFrom({ update: UPDATE }));
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "a" }) });
            await settle();
            expect(byId("brickMadeFrom")).not.toBeNull();
            await click("brickTemplateReview");
            const given = game.openModal.mock.calls.at(-1)![1] as {
                onDone: (next: unknown, taken?: string[], noTemplate?: boolean) => void;
            };
            given.onDone(undefined, [], true);
            await settle();
            expect(byId("brickMadeFrom")).toBeNull();
            // And it is not read again for it
            expect(game.getMadeFrom).toHaveBeenCalledTimes(1);
        });

        it("reads the page again after the sheet's change, so a read that began after it is never lost", async () => {
            game.getMadeFrom.mockResolvedValueOnce(madeFrom({ update: UPDATE }));
            part = new BrickMadeFrom({ target, props: props({ refreshKey: "a" }) });
            await settle();
            await click("brickTemplateReview");
            const given = game.openModal.mock.calls.at(-1)![1] as {
                onDone: (next: unknown, taken?: string[]) => void;
            };
            game.getMadeFrom.mockResolvedValue(madeFrom({ update: null }));
            given.onDone({ ...madeFrom({ update: null }), update: null }, []);
            await settle();
            expect(game.getMadeFrom).toHaveBeenCalledTimes(2);
            expect(byId("brickTemplateUpdated")).toBeNull();
        });

        it("offers Review when the template was updated", async () => {
            game.getMadeFrom.mockResolvedValue(madeFrom({ update: UPDATE }));
            part = new BrickMadeFrom({ target, props: props() });
            await settle();
            expect(byId("brickTemplateUpdated")).not.toBeNull();
            await click("brickTemplateReview");
            expect(game.openModal).toHaveBeenCalledWith(
                TemplateUpdateSheet,
                expect.objectContaining({ brickId: "n1", makerName: "Omar" })
            );
        });
    });

    describe("Template updated", () => {
        const props = (over: Record<string, unknown> = {}) => ({
            isOpen: true,
            brickId: "n1",
            name: "Beat",
            makerName: "Omar",
            update: READ_UPDATE,
            onDone: vi.fn(),
            ...over,
        });

        it("starts with nothing picked, and Keep mine takes nothing", async () => {
            game.takeTemplateUpdate.mockResolvedValue(madeFrom());
            const given = props();
            part = new TemplateUpdateSheet({ target, props: given });
            await settle();
            expect(all("templateUpdateChange")).toHaveLength(2);
            expect(byId<HTMLButtonElement>("templateTake")?.disabled).toBe(true);
            await click("templateKeepMine");
            expect(game.takeTemplateUpdate).toHaveBeenCalledWith("n1", 2, []);
            expect(given.onDone).toHaveBeenCalled();
        });

        it("takes only what was picked", async () => {
            game.takeTemplateUpdate.mockResolvedValue(madeFrom());
            const given = props();
            part = new TemplateUpdateSheet({ target, props: given });
            await settle();
            all("templateUpdateChange")[1].click();
            await tick();
            await click("templateTake");
            expect(game.takeTemplateUpdate).toHaveBeenCalledWith("n1", 2, ["firstThing"]);
            expect(given.onDone).toHaveBeenCalledWith(expect.anything(), ["firstThing"]);
        });

        it("keeps the sheet open, and says so, when the reread after a conflict fails", async () => {
            game.takeTemplateUpdate.mockRejectedValue(Object.assign(new Error("changed"), { status: 409 }));
            game.getMadeFrom.mockRejectedValue(new Error("offline"));
            const given = props();
            part = new TemplateUpdateSheet({ target, props: given });
            await settle();
            await click("templateKeepMine");
            expect(game.closeModal).not.toHaveBeenCalled();
            expect(given.onDone).not.toHaveBeenCalled();
            expect(game.warn).toHaveBeenCalled();
        });

        it("closes when the reread after a conflict says no update remains", async () => {
            game.takeTemplateUpdate.mockRejectedValue(Object.assign(new Error("changed"), { status: 409 }));
            game.getMadeFrom.mockResolvedValue(madeFrom({ update: null }));
            const given = props();
            part = new TemplateUpdateSheet({ target, props: given });
            await settle();
            await click("templateKeepMine");
            expect(game.closeModal).toHaveBeenCalled();
            expect(given.onDone).toHaveBeenCalled();
        });

        it("says the Brick has no template any more, not that nothing changed, when the reread says it is gone", async () => {
            game.takeTemplateUpdate.mockRejectedValue(Object.assign(new Error("changed"), { status: 409 }));
            game.getMadeFrom.mockRejectedValue(Object.assign(new Error("gone"), { status: 404 }));
            const given = props();
            part = new TemplateUpdateSheet({ target, props: given });
            await settle();
            await click("templateKeepMine");
            expect(given.onDone).toHaveBeenCalledWith(undefined, [], true);
            expect(game.closeModal).toHaveBeenCalled();
        });

        it("says the template changed again when Orbit answers 409, and keeps the sheet open", async () => {
            game.takeTemplateUpdate.mockRejectedValue(Object.assign(new Error("changed"), { status: 409 }));
            game.getMadeFrom.mockResolvedValue(madeFrom({ update: { ...UPDATE, version: 3 } }));
            part = new TemplateUpdateSheet({ target, props: props() });
            await settle();
            await click("templateKeepMine");
            expect(byId("templateUpdateAgain")).not.toBeNull();
            expect(game.closeModal).not.toHaveBeenCalled();
        });
    });
});
