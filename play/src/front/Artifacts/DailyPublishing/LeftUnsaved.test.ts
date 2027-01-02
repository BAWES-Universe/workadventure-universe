import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { readable } from "svelte/store";
import { wordsFor } from "../../../i18n/dailyPublishing";
import { type Personal, loadPersonal, loadTeam } from "./api";
import { dailyPublishing } from "./mount";
import DailyPublishing from "./DailyPublishing.svelte";

// The tests run Svelte's server build, where onMount does nothing: the view reloads on return from onMount.
vi.mock("svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const internal = await import("svelte/internal");
    return {
        ...actual,
        onMount: (run: () => unknown) => {
            internal.get_current_component().$$.on_mount.push(run);
        },
    };
});
vi.mock("../../../i18n/i18n-svelte", () => ({ locale: readable("en-US") }));
const signedIn = vi.hoisted(() => ({ value: true }));
vi.mock("../../Connection/LocalUserStore", () => ({ localUserStore: { isLogged: () => signedIn.value } }));
vi.mock("../chatArtifactsList", () => ({ yourArtifactsList: () => readable({ artifacts: [] }) }));
vi.mock("./api", () => ({ loadPersonal: vi.fn(), loadTeam: vi.fn() }));

const quiz = { artifactId: "quiz", version: 1, title: "Quiz", kind: "app", makerName: "Sam", canPin: true };
const sara: Personal = {
    userId: "sara",
    today: "2026-12-15",
    doneToday: false,
    streak: 1,
    points: null,
    week: [],
    teams: [{ id: "falcon", name: "Falcon Studio" }],
    days: [{ date: "2026-12-14", items: [quiz] }],
    pins: [],
};
const words = wordsFor("en-US");
function click(name: string) {
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === name);
    if (!button) throw new Error(name);
    button.click();
}
const fields = () => Array.from(document.querySelectorAll("textarea"));
const written = () => fields().map((field) => field.value);
async function type(field: HTMLTextAreaElement, value: string) {
    field.value = value;
    field.dispatchEvent(new Event("input"));
    await tick();
}
async function openDay() {
    document.querySelector<HTMLButtonElement>(".calendar button.published")?.click();
    await tick();
}
const later = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve);
    });

/** One artifact's window, with the row every "Open here" item gets. */
function artifactPanel(inside: string) {
    const panel = document.createElement("div");
    panel.className = "artifact";
    panel.innerHTML = "<header></header>" + inside;
    document.body.appendChild(panel);
    const row = panel.querySelector("header");
    if (!row) throw new Error("Missing row");
    return { panel, action: dailyPublishing(row) };
}

describe("Leaving a day, and publishing before Yours was ever opened", () => {
    let shell: DailyPublishing | undefined;
    let action: ReturnType<typeof dailyPublishing>;
    afterEach(() => {
        shell?.$destroy();
        shell = undefined;
        action?.destroy();
        action = undefined;
        signedIn.value = true;
        vi.resetAllMocks();
        document.body.replaceChildren();
    });

    it("gives back writing left unsaved when the person goes Back or to another tab", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        vi.mocked(loadTeam).mockRejectedValue(new Error("unused"));
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(document.querySelectorAll(".calendar button.published")).toHaveLength(1));
        await openDay();
        click(words.pin);
        await tick();
        const [why, note] = fields();
        await type(why, "Half a reason");
        await type(note, "Half a thought");

        document.querySelector<HTMLButtonElement>('[data-testid="savedBack"]')?.click();
        await tick();
        await openDay();
        expect(written()).toEqual(["Half a reason", "Half a thought"]);

        click(words.library);
        await tick();
        click(words.yours);
        await tick();
        await openDay();
        expect(written()).toEqual(["Half a reason", "Half a thought"]);
    });

    it("sends the time zone once when an owner can share from one artifact", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        const opened = artifactPanel("");
        action = opened.action;
        await later();
        expect(loadPersonal).not.toHaveBeenCalled();
        const share = document.createElement("button");
        share.dataset.testid = "artifactShare";
        opened.panel.appendChild(share);
        await vi.waitFor(() => expect(loadPersonal).toHaveBeenCalledTimes(1));
        share.remove();
        opened.panel.appendChild(share);
        await later();
        expect(loadPersonal).toHaveBeenCalledTimes(1);
    });

    it("sends nothing for a guest", async () => {
        signedIn.value = false;
        action = artifactPanel('<button data-testid="artifactShare"></button>').action;
        await later();
        expect(loadPersonal).not.toHaveBeenCalled();
    });
});
