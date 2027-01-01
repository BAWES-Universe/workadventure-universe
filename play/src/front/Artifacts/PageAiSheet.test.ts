import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { tick } from "svelte";
import { loadLocale } from "../../i18n/i18n-util.sync";
import { setLocale } from "../../i18n/i18n-svelte";
import PageAiSheet from "./PageAiSheet.svelte";
import type { ArtifactAiOwner } from "./ArtifactApi";

const owner: ArtifactAiOwner = {
    job: {
        instruction: "Write a short bedtime story.",
        sends: [
            { name: "name", label: "Name" },
            { name: "loves", label: "loves" },
        ],
        returns: "A short story",
        hash: "h".repeat(64),
    },
    state: "waiting",
    runsOn: null,
    usesPerDay: null,
    usesPerVisitor: null,
    triesPerVisitor: null,
    answerTokens: null,
    answerMax: 32000,
    usedToday: 0,
    keys: [],
    universeLeft: null,
    universeResetsAt: null,
    liveStillRuns: false,
    waitsForPublish: false,
};

let sheet: PageAiSheet | undefined;

function open(props: { owner?: ArtifactAiOwner; fromPublish?: boolean } = {}) {
    const events: [string, unknown][] = [];
    sheet = new PageAiSheet({ target: document.body, props: { owner, ...props } });
    for (const name of ["allow", "without", "close"] as const) {
        sheet.$on(name, (event: CustomEvent) => events.push([name, event.detail]));
    }
    return events;
}
const byId = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
    document.querySelector<T>(`[data-testid="${id}"]`) as T;
async function type(id: string, value: string) {
    const input = byId<HTMLInputElement>(id);
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await tick();
}

describe('"AI in this page" (item 45)', () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        sheet?.$destroy();
        sheet = undefined;
    });

    it("shows the one job, waits for an explicit payer and fills in no number: each must be typed before the yes", async () => {
        const events = open();
        expect(document.body.textContent).toContain("Write a short bedtime story.");
        expect(document.body.textContent).toContain("Name, loves");
        expect(document.body.textContent).toContain("Added in Universe, never in the page");
        expect(byId<HTMLInputElement>("artifactAiUniverse").checked).toBe(false);
        expect(byId<HTMLInputElement>("artifactAiPerDay").value).toBe("");
        expect(byId("artifactAiAllow").disabled).toBe(true);
        await type("artifactAiPerDay", "20");
        await type("artifactAiPerVisitor", "0");
        expect(byId("artifactAiAllow").disabled).toBe(true);
        await type("artifactAiPerVisitor", "3");
        // How often one visitor may try, failed tries included, is theirs to choose too
        expect(byId("artifactAiAllow").disabled).toBe(true);
        await type("artifactAiTries", "6");
        expect(byId("artifactAiAllow").disabled).toBe(true);
        byId<HTMLInputElement>("artifactAiUniverse").click();
        await tick();
        // The answer length shows what applies until they choose one
        expect(byId<HTMLInputElement>("artifactAiLength").placeholder).toBe("32000");
        await type("artifactAiLength", "100");
        expect(byId("artifactAiAllow").disabled).toBe(true);
        await type("artifactAiLength", "");
        byId("artifactAiAllow").click();
        await type("artifactAiLength", "700");
        byId("artifactAiAllow").click();
        const allowed = {
            hash: owner.job.hash,
            runsOn: "universe-ai",
            usesPerDay: 20,
            usesPerVisitor: 3,
            triesPerVisitor: 6,
        };
        expect(events).toEqual([
            ["allow", { ...allowed, answerTokens: null }],
            ["allow", { ...allowed, answerTokens: 700 }],
        ]);
        expect(byId("artifactAiWithout")).toBeNull();
    });

    it("starts a changed job blank while a previous job is still running", () => {
        open({ owner: { ...owner, liveStillRuns: true, runsOn: "universe-ai", usesPerDay: 9, usesPerVisitor: 1, triesPerVisitor: 2, answerTokens: 700 } });
        expect(byId<HTMLInputElement>("artifactAiUniverse").checked).toBe(false);
        for (const id of ["PerDay", "PerVisitor", "Tries", "Length"]) {
            expect(byId<HTMLInputElement>("artifactAi" + id).value).toBe("");
        }
        expect(byId("artifactAiAllow").disabled).toBe(true);
    });

    it("leaves a removed key unselected until the maker chooses another payer", () => {
        open({ owner: { ...owner, state: "on", runsOn: "gone", usesPerDay: 9, usesPerVisitor: 1, triesPerVisitor: 2 } });
        expect(byId<HTMLInputElement>("artifactAiUniverse").checked).toBe(false);
        expect(byId("artifactAiAllow").disabled).toBe(true);
    });

    it("lists the owner's own keys, keeps what they chose before, and offers publishing without the AI from Publish", () => {
        const events = open({
            fromPublish: true,
            owner: {
                ...owner,
                state: "on",
                runsOn: "k1",
                usesPerDay: 9,
                usesPerVisitor: 1,
                triesPerVisitor: 2,
                keys: [
                    { id: "k1", name: "My key", model: "small", working: false, answerMax: 8000 },
                    { id: "k2", name: "Bare key", model: null, working: false, answerMax: 8000 },
                ],
            },
        });
        expect(byId<HTMLInputElement>("artifactAiKey").checked).toBe(true);
        expect(document.body.textContent).toContain("My key · small");
        expect(document.body.textContent).toContain("Bare key");
        expect(document.body.textContent).not.toContain("null");
        expect(byId<HTMLInputElement>("artifactAiLength").placeholder).toBe("8000");
        expect(document.body.textContent).toContain("Not working right now");
        expect(byId<HTMLInputElement>("artifactAiPerDay").value).toBe("9");
        byId("artifactAiWithout").click();
        byId("artifactAiBack").click();
        expect(events.map(([name]) => name)).toEqual(["without", "close"]);
    });
});
