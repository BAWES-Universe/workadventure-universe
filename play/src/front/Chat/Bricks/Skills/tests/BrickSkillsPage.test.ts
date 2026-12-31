import { tick } from "svelte";
import { writable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** The Skills screens of a Brick (approved item 21): the list, adding one from a link, what is shown before it is added, and Cancel. */
const game = vi.hoisted(() => ({
    brickSkills: vi.fn<() => Promise<unknown>>(),
    brickSkill: vi.fn<() => Promise<unknown>>(),
    changeBrickSkills: vi.fn<(id: string, change: Record<string, unknown>) => Promise<unknown>>(),
    tellBrickChanged: vi.fn<() => Promise<void>>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../BrickChat", () => ({ openBrickChat: vi.fn() }));
const warn = vi.hoisted(() => vi.fn<(message: string) => void>());
vi.mock("../../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: warn } }));
vi.mock("../../MyBricksStore", async () => ({
    myBricksStore: (await import("svelte/store")).writable([{ id: "brick-1", name: "Scout" }]),
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import BrickSkillOfferCard from "../BrickSkillOfferCard.svelte";
import BrickSkillsPage from "../BrickSkillsPage.svelte";
import { brickSkills } from "../BrickSkillStore";

const skill = {
    id: "s1",
    title: "Check supplier invoices",
    description: "Add up the lines.",
    source: "taught",
    origin: null,
    on: true,
    addedAt: "2026-12-12T10:00:00.000Z",
    programs: 0,
    files: 1,
};
const list = { skills: [skill], universe: [] };

let target: HTMLElement;
let page: BrickSkillsPage | undefined;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => target.querySelector<T>(`[data-testid="${id}"]`);
const settle = async () => {
    for (let i = 0; i < 5; i++) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        // eslint-disable-next-line no-await-in-loop
        await tick();
    }
};

async function paste(link: string) {
    byId("skillAdd")?.click();
    await tick();
    const input = byId<HTMLInputElement>("skillLink")!;
    input.value = link;
    input.dispatchEvent(new Event("input"));
    await tick();
    byId("skillLook")?.click();
    await settle();
}

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});

beforeEach(() => {
    game.brickSkills.mockResolvedValue(list);
    game.tellBrickChanged.mockResolvedValue(undefined);
    target = document.createElement("div");
    document.body.appendChild(target);
    page = new BrickSkillsPage({ target, props: { botId: "brick-1", name: "Scout", onBack: vi.fn() } });
});

afterEach(() => {
    page?.$destroy();
    setLocale("en-US");
    target.remove();
    vi.clearAllMocks();
});

describe("a Brick's Skills", () => {
    it("lists each with where it came from, and switches one off", async () => {
        await settle();
        expect(target.textContent).toContain("A skill is a set of steps Scout follows for one kind of job.");
        expect(byId("skillRow")?.textContent).toContain("Taught by you, ");
        game.changeBrickSkills.mockResolvedValue({ skills: [{ ...skill, on: false }], universe: [] });
        byId("skillOn")?.click();
        await settle();
        expect(game.changeBrickSkills).toHaveBeenCalledWith("brick-1", { action: "on", id: "s1", on: false });
        expect(game.tellBrickChanged).toHaveBeenCalledWith("brick-1");
    });

    it("shows what a linked skill does before it is added, then adds it", async () => {
        await settle();
        game.changeBrickSkills.mockResolvedValueOnce({ id: "d1" }).mockResolvedValue(list);
        game.brickSkill.mockResolvedValue({
            ...skill,
            id: "d1",
            title: "PDF forms",
            source: "link",
            origin: "github.com/anthropics/skills",
            programs: 2,
            status: "checked",
            reason: null,
            files: [{ path: "SKILL.md", text: "# PDF" }],
        });
        await paste("github.com/anthropics/skills/pdf");
        expect(game.changeBrickSkills).toHaveBeenCalledWith("brick-1", {
            action: "look",
            link: "github.com/anthropics/skills/pdf",
        });
        const text = byId("skillChecked")?.textContent ?? "";
        expect(text).toContain("Nothing harmful found");
        expect(text).toContain("Runs 2 small programs");
        expect(text).toContain("No new access");
        expect(byId("skillReadFiles")?.textContent).toContain("Read the 1 file");
        byId("skillAddTo")?.click();
        await settle();
        expect(game.changeBrickSkills).toHaveBeenLastCalledWith("brick-1", { action: "add", id: "d1" });
        expect(byId("skillRow")).not.toBeNull();
    });

    /** A checked draft on screen, and an Add whose answer the test gives when it likes */
    async function pressAdd(replaces?: string, cancelImmediately = false) {
        await settle();
        game.changeBrickSkills.mockResolvedValueOnce({ id: "d1" });
        game.brickSkill.mockResolvedValue({
            ...skill,
            id: "d1",
            status: "checked",
            reason: null,
            ...(replaces ? { replaces: { title: replaces } } : {}),
            files: [{ path: "SKILL.md", text: "# PDF" }],
        });
        await paste("github.com/anthropics/skills/pdf");
        let answer: (value: unknown) => void = () => undefined;
        let refuse: (reason: unknown) => void = () => undefined;
        game.changeBrickSkills.mockReturnValueOnce(
            new Promise((resolve, reject) => {
                answer = resolve;
                refuse = reject;
            })
        );
        byId("skillAddTo")?.click();
        if (cancelImmediately) byId("skillCancel")?.click();
        await settle();
        return { answer, refuse };
    }
    const tapCancelAndBack = async () => {
        byId("skillCancel")?.click();
        byId("edit-panel-back")?.click();
        await settle();
    };
    const sent = () => game.changeBrickSkills.mock.calls.map(([, change]) => change.action);

    it.each([
        ["a new skill", undefined, "en-US" as const, "Adding…"],
        ["one that replaces a skill", "Check supplier invoices", "en-US" as const, "Adding…"],
        ["a new skill", undefined, "ar-SA" as const, "جارٍ الإضافة…"],
        ["one that replaces a skill", "Check supplier invoices", "ar-SA" as const, "جارٍ الإضافة…"],
    ])(
        "waits for the Add of %s (%s, %s): Cancel and Back throw nothing away",
        async (_what, replaces, language, label) => {
            loadLocale(language);
            setLocale(language);
            const { answer } = await pressAdd(replaces);
            expect(byId("skillAddTo")?.textContent).toBe(label);
            if (replaces) expect(byId("skillChecked")?.textContent).toContain(replaces);
            expect(byId<HTMLButtonElement>("skillAddTo")?.disabled).toBe(true);
            expect(byId<HTMLButtonElement>("skillCancel")?.disabled).toBe(true);
            await tapCancelAndBack();
            expect(sent()).toEqual(["look", "add"]);
            expect(byId("skillChecked")).not.toBeNull();
            answer(list);
            await settle();
            expect(byId("skillRow")).not.toBeNull();
        }
    );

    it("ignores a Cancel already dispatched before the disabled button is painted", async () => {
        const { answer } = await pressAdd(undefined, true);
        expect(sent()).toEqual(["look", "add"]);
        expect(byId("skillChecked")).not.toBeNull();
        answer(list);
        await settle();
        expect(byId("skillRow")).not.toBeNull();
    });

    it.each([
        ["en-US" as const, "It already has 100 skills. Remove one first.", "Add to Scout"],
        ["ar-SA" as const, "لديه 100 مهارة بالفعل. أزل واحدة أولاً.", "أضف إلى Scout"],
    ])("keeps the checked skill and explains a refused Add in %s before retry", async (language, reason, addTo) => {
        loadLocale(language);
        setLocale(language);
        const { refuse } = await pressAdd();
        await tapCancelAndBack();
        refuse({ code: "full" });
        await settle();
        expect(warn).toHaveBeenCalledWith(reason);
        expect(byId("skillChecked")).not.toBeNull();
        expect(byId("skillAddTo")?.textContent).toBe(addTo);
        expect(byId<HTMLButtonElement>("skillCancel")?.disabled).toBe(false);
        game.changeBrickSkills.mockResolvedValueOnce(list);
        byId("skillAddTo")?.click();
        await settle();
        expect(sent()).toEqual(["look", "add", "add"]);
        expect(byId("skillRow")).not.toBeNull();
    });

    it("stays on the review when the Add is refused, says why, and takes Add again", async () => {
        const { refuse } = await pressAdd("Check supplier invoices");
        await tapCancelAndBack();
        refuse(new Error("no"));
        await settle();
        expect(warn).toHaveBeenCalledWith("That didn’t work. Try again.");
        expect(byId("skillChecked")).not.toBeNull();
        expect(byId("skillAddTo")?.textContent).toBe("Add to Scout");
        expect(byId<HTMLButtonElement>("skillCancel")?.disabled).toBe(false);
        game.changeBrickSkills.mockResolvedValueOnce(list);
        byId("skillAddTo")?.click();
        await settle();
        expect(sent()).toEqual(["look", "add", "add"]);
        expect(byId("skillRow")).not.toBeNull();
    });

    it("goes on asking after an answer that came while the files were open", async () => {
        await settle();
        game.changeBrickSkills.mockResolvedValue({ id: "d1" });
        const draft = { ...skill, id: "d1", reason: null, files: [{ path: "SKILL.md", text: "# PDF" }] };
        let answer: (value: unknown) => void = () => undefined;
        game.brickSkill.mockResolvedValueOnce({ ...draft, status: "checking" });
        await paste("github.com/anthropics/skills/pdf");
        game.brickSkill.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        // The next look, two seconds on, is still on its way when the files are opened
        await vi.waitFor(() => expect(game.brickSkill).toHaveBeenCalledTimes(2), { timeout: 4_000 });
        byId("skillReadFiles")?.click();
        await tick();
        answer({ ...draft, status: "checked" });
        await settle();
        game.brickSkill.mockResolvedValue({ ...draft, status: "checked" });
        byId("edit-panel-back")?.click();
        await settle();
        expect(byId("skillChecked")).not.toBeNull();
        expect(byId("skillReading")).toBeNull();
    });

    it("offers no Add for a refused one, and says why", async () => {
        await settle();
        game.changeBrickSkills.mockResolvedValue({ id: "d2" });
        game.brickSkill.mockResolvedValue({
            ...skill,
            id: "d2",
            source: "link",
            status: "refused",
            reason: "It sends your files away.",
            files: [],
        });
        await paste("github.com/x/y");
        expect(byId("skillRefused")?.textContent).toContain("It sends your files away.");
        expect(byId("skillAddTo")).toBeNull();
    });

    it("says a link it cannot use in plain words", async () => {
        await settle();
        game.changeBrickSkills.mockRejectedValue(Object.assign(new Error("bad_link"), { code: "bad_link" }));
        await paste("example.com/x");
        expect(byId("skillProblem")?.textContent).toContain("Paste a GitHub link to a skill.");
    });
});

describe("the Brick's offer to keep the steps", () => {
    it("saves them on Save skill, and goes when the message is deleted", async () => {
        const deleted = writable(false);
        const holder = document.createElement("div");
        document.body.appendChild(holder);
        const offer = { botId: "brick-1", title: "Check invoices", steps: "Add up the lines." };
        const card = new BrickSkillOfferCard({ target: holder, props: { offer, messageId: "$m1", deleted } });
        await settle();
        game.changeBrickSkills.mockResolvedValue({ skills: [{ ...skill, title: offer.title }], universe: [] });
        game.brickSkill.mockResolvedValue({
            ...skill,
            title: offer.title,
            status: "added",
            reason: null,
            files: [{ path: "SKILL.md", text: `\n# ${offer.title}\n\n${offer.steps}\n` }],
        });
        holder.querySelector<HTMLButtonElement>(`[data-testid="skillOfferSave"]`)?.click();
        await settle();
        expect(game.changeBrickSkills).toHaveBeenCalledWith("brick-1", {
            action: "teach",
            title: offer.title,
            steps: offer.steps,
        });
        expect(holder.textContent).toContain("Saved to Scout's skills");
        deleted.set(true);
        await tick();
        expect(holder.querySelector(`[data-testid="brickSkillOffer"]`)).toBeNull();
        card.$destroy();
        holder.remove();
    });

    const offer = { botId: "brick-1", title: skill.title, steps: "Add up the lines.\nList anything odd." };
    const taught = (steps: string) => ({
        ...skill,
        status: "added",
        reason: null,
        files: [{ path: "SKILL.md", text: `---\nname: x\ndescription: "y"\n---\n\n# ${skill.title}\n\n${steps}\n` }],
    });
    async function offerCard() {
        const holder = document.createElement("div");
        document.body.appendChild(holder);
        const card = new BrickSkillOfferCard({ target: holder, props: { offer, messageId: "$m2" } });
        await settle();
        const find = <T extends HTMLElement = HTMLElement>(id: string) =>
            holder.querySelector<T>(`[data-testid="${id}"]`);
        const done = () => {
            card.$destroy();
            holder.remove();
        };
        return { find, done };
    }

    it("says saved only when these very steps are the ones kept", async () => {
        game.brickSkill.mockResolvedValue(taught(offer.steps));
        const same = await offerCard();
        expect(same.find("skillOfferSaved")).not.toBeNull();
        expect(same.find("skillOfferSave")).toBeNull();
        same.done();

        game.brickSkill.mockResolvedValue(taught("Add up the lines."));
        const other = await offerCard();
        expect(other.find("skillOfferSaved")).toBeNull();
        expect(other.find("skillOfferSave")).not.toBeNull();
        other.done();
    });

    it("stops saying saved once the skill is replaced or removed", async () => {
        // Orbit keeps one taught skill per title: saving again replaces it under a new id
        let kept: { id: string; steps: string } | undefined;
        game.brickSkills.mockResolvedValue({ skills: [], universe: [] });
        game.changeBrickSkills.mockImplementation((_id, change) => {
            kept = { id: kept ? "s3" : "s2", steps: String(change.steps) };
            return Promise.resolve({ skills: [{ ...skill, id: kept.id }], universe: [] });
        });
        game.brickSkill.mockImplementation(() => Promise.resolve({ ...taught(kept?.steps ?? ""), id: kept?.id }));
        const first = await offerCard();
        const second = await offerCard();
        second.find("skillOfferChange")?.click();
        await tick();
        const steps = second.find<HTMLTextAreaElement>("skillOfferSteps")!;
        steps.value = "Only add up the lines.";
        steps.dispatchEvent(new Event("input"));
        await tick();

        first.find("skillOfferSave")?.click();
        await settle();
        expect(first.find("skillOfferSaved")).not.toBeNull();
        second.find("skillOfferSave")?.click();
        await settle();
        expect(second.find("skillOfferSaved")).not.toBeNull();
        expect(first.find("skillOfferSaved")).toBeNull();
        expect(first.find("skillOfferSave")).not.toBeNull();

        brickSkills.update((all) => new Map(all).set("brick-1", { skills: [], universe: [] }));
        await settle();
        expect(second.find("skillOfferSaved")).toBeNull();
        first.done();
        second.done();
    });

    it("holds the offer still while it is being saved", async () => {
        game.brickSkills.mockResolvedValue({ skills: [], universe: [] });
        const card = await offerCard();
        card.find("skillOfferChange")?.click();
        await tick();
        game.changeBrickSkills.mockReturnValueOnce(
            new Promise(() => {
                // Never answered: the save stays on its way
            })
        );
        card.find("skillOfferSave")?.click();
        await settle();
        for (const id of ["skillOfferTitle", "skillOfferSteps", "skillOfferSave", "skillOfferNo"]) {
            expect(card.find<HTMLButtonElement>(id)?.disabled).toBe(true);
        }
        card.done();
    });
});
