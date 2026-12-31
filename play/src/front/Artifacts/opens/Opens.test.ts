import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { readable, writable } from "svelte/store";
import type { Writable } from "svelte/store";
import { locale } from "../../../i18n/i18n-svelte";
import type { ArtifactOpens } from "../../../pusher/services/ArtifactsService";
import { summary, type Owned } from "./opens";
import OwnedRow from "./OwnedRow.svelte";
import Opens from "./Opens.svelte";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    const { onMount } = await vi.importActual<Pick<typeof SvelteRuntime, "onMount">>("svelte/internal");
    return { ...svelte, onMount };
});
vi.mock("../../../i18n/i18n-svelte", () => ({ locale: writable("en-US"), default: readable({}) }));
vi.mock("../../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "fixture" } }));
vi.mock("../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "/" }));
vi.mock("../../Chat/Components/Room/Details/ArtifactRow.svelte", async () => ({
    default: (await import("../../Components/Cowebsites/ArtifactTestStub.svelte")).default,
}));

const artifact: Owned = {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Winter menu",
    kind: "page",
    owner: null,
    makerName: "Scout",
    version: 4,
    updatedAt: "2026-12-28T20:30:00Z",
    yours: true,
    openScope: "public",
    opens7d: { opened: 118, capped: true },
};
const range = {
    opened: 118,
    people: 27,
    capped: true,
    series: [{ date: "2026-12-28", opened: 118 }],
    sources: { game: 73, public: 45 },
};
const sample: ArtifactOpens = {
    since: "2026-08-01",
    ranges: {
        "7": range,
        "30": { ...range, opened: null, people: null, series: null, sources: null },
        all: {
            ...range,
            opened: 4180,
            people: 902,
            series: [{ date: "2026-08-01", opened: 4180 }],
            sources: { game: 1190, public: 2990 },
        },
    },
};

const language = locale as unknown as Writable<string>;
const find = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const totals = () => Array.from(document.querySelectorAll("dl:first-of-type dd"), (node) => node.textContent);
const send = vi.fn();
const back = vi.fn();
const unavailable = vi.fn();
let view: { $destroy(): void } | undefined;

async function open(answer = sample) {
    send.mockResolvedValueOnce({ ok: true, status: 200, json: () => answer });
    vi.stubGlobal("fetch", send);
    const button = document.createElement("button");
    document.body.appendChild(button);
    view = new Opens({ target: document.body, props: { selected: { artifact, button, unavailable }, back } });
    await vi.waitFor(() => expect(totals()).toHaveLength(2));
    return button;
}

describe("a maker’s opens", () => {
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        document.body.replaceChildren();
        vi.unstubAllGlobals();
        vi.resetAllMocks();
        language.set("en-US");
    });

    it("leaves private, someone else's and older Orbit rows alone, including when counts are missing", async () => {
        for (const variant of [
            { openScope: "me" },
            { openScope: undefined },
            { yours: false },
            { opens7d: undefined },
        ]) {
            expect(summary({ ...artifact, ...variant })).toBeUndefined();
        }
        const inspect = vi.fn();
        const row = new OwnedRow({ target: document.body, props: { artifact, inspect } });
        view = row;
        expect(find("artifactOpens")?.textContent).toContain("At least 118");
        (find("artifactOpens") as HTMLButtonElement).click();
        expect(inspect).toHaveBeenCalledWith(expect.objectContaining({ artifact }));
        row.$set({ artifact: { ...artifact, openScope: "me" } });
        await tick();
        expect(find("artifactOpens")).toBeNull();
    });

    it("marks capped opens everywhere, uses only the server's snapshot, and restores focus", async () => {
        const button = await open();
        expect(totals()).toEqual(["At least 118", "27"]);
        expect(find("opensChart")?.textContent).toContain("At least 118");
        expect(find("opensSources")?.textContent).toContain("At least 73");
        expect(document.body.textContent).toContain("On very busy minutes we stop counting");
        const choices = document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]");
        choices[1].click();
        await tick();
        expect(totals()).toEqual(["Hidden", "Hidden"]);
        expect(find("opensChart")).toBeNull();
        expect(find("opensSources")).toBeNull();
        choices[2].click();
        await tick();
        expect(totals()).toEqual(["At least 4,180", "902"]);
        expect(document.body.textContent).toContain("Counting since Aug 1, 2026");
        expect(send).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledWith(
            `/artifacts/${artifact.id}/opens`,
            expect.objectContaining({ body: "{}", cache: "no-store" })
        );
        document.querySelector<HTMLButtonElement>('button[aria-label="Back to Your artifacts"]')?.click();
        await tick();
        expect(back).toHaveBeenCalledOnce();
        expect(document.activeElement).toBe(button);
    });

    it("shows Fewer than 5 for four people, without days or sources", async () => {
        await open({
            ...sample,
            ranges: {
                ...sample.ranges,
                "7": { ...range, opened: 4, capped: false, people: null, small: true, series: null, sources: null },
            },
        });
        expect(totals()).toEqual(["4", "Fewer than 5"]);
        expect(find("opensChart")).toBeNull();
        expect(find("opensSources")).toBeNull();
        expect(document.body.textContent).not.toContain("At least");
    });

    it("uses Arabic numerals, the maker's calendar labels, RTL, and English elsewhere", async () => {
        language.set("ar-SA");
        await open();
        expect(find("opensDetail")?.getAttribute("dir")).toBe("rtl");
        expect(totals()).toEqual(["على الأقل ١١٨", "٢٧"]);
        expect(find("opensChart")?.textContent).toContain("الاثنين");
        expect(find("opensSources")?.textContent).toContain("داخل يونيفرس");
        language.set("fr-FR");
        await tick();
        expect(find("opensDetail")?.getAttribute("dir")).toBe("ltr");
        expect(document.body.textContent).toContain("You see how many, never who.");
    });

    it("hides a missing route without showing a failure, and retries a temporary outage on reconnect", async () => {
        send.mockResolvedValueOnce({ ok: false, status: 503 }).mockResolvedValueOnce({ ok: false, status: 404 });
        vi.stubGlobal("fetch", send);
        view = new Opens({
            target: document.body,
            props: { selected: { artifact, button: document.createElement("button"), unavailable }, back },
        });
        await vi.waitFor(() => expect(document.body.textContent).toContain("Try again"));
        window.dispatchEvent(new Event("online"));
        await vi.waitFor(() => expect(unavailable).toHaveBeenCalledOnce());
        expect(back).toHaveBeenCalledOnce();
        expect(document.body.textContent).not.toContain("Try again");
    });
});
