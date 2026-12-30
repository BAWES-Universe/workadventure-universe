import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { readable, type Writable } from "svelte/store";
import { locale } from "../../../i18n/i18n-svelte";
import { wordsFor } from "../../../i18n/dailyPublishing";
import { locales } from "../../../i18n/i18n-util";
import { loadLocale } from "../../../i18n/i18n-util.sync";
import { type Personal, loadPersonal, loadTeam } from "./api";
import { weekFor, receipt } from "./calendar";
import { mount } from "./window";
import DailyPublishing from "./DailyPublishing.svelte";
import DiscoverFilled from "./tests/DiscoverFilled.svelte";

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
vi.mock("../../../i18n/i18n-svelte", async () => {
    const { writable } = await import("svelte/store");
    return { locale: writable("en-US") };
});
const account = vi.hoisted(() => ({ signedIn: true }));
vi.mock("../../Connection/LocalUserStore", () => ({ localUserStore: { isLogged: () => account.signedIn } }));
vi.mock("../chatArtifactsList", () => ({
    yourArtifactsList: () => readable({ artifacts: [{ id: "quiz", title: "Quiz" }] }),
}));
vi.mock("./api", () => ({ loadPersonal: vi.fn(), loadTeam: vi.fn() }));

const quiz = { artifactId: "quiz", version: 1, title: "Monday quiz", kind: "app", makerName: "Sam" };
const mon = "2026-12-14";
const tue = "2026-12-15";
const original = { date: mon, items: [quiz] };
const improved = { date: tue, items: [{ ...quiz, version: 2, title: "Tuesday quiz" }] };
const sara: Personal = {
    today: tue,
    week: weekFor(tue),
    teams: [{ id: "falcon", name: "Falcon Studio" }],
    days: [original],
    pins: [],
};
const words = wordsFor("en-US");
const text = () => document.body.textContent;
function click(name: string) {
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === name);
    if (!button) throw new Error(name);
    button.click();
}

describe("Sara’s week", () => {
    let shell: DailyPublishing | undefined;
    let stop: (() => void) | undefined;
    afterEach(() => {
        shell?.$destroy();
        shell = undefined;
        stop?.();
        stop = undefined;
        vi.resetAllMocks();
        account.signedIn = true;
        (locale as unknown as Writable<string>).set("en-US");
        document.body.replaceChildren();
    });

    it("shows where a share went and whether Discover has listed it yet", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        const open = vi.fn();
        await shell.shared({ destination: "team", team: "Falcon Studio", open });
        await tick();
        expect(text()).toContain("Added to Falcon Studio");
        click(words.there);
        expect(open).toHaveBeenCalledOnce();
        await shell.shared({ destination: "discover", listed: false, open });
        await tick();
        expect(text()).toContain(words.checking);
        expect(text()).not.toContain(words.listed);
        await shell.shared({ destination: "discover", listed: true, open });
        await tick();
        expect(text()).toContain(words.listed);
        expect(text()).not.toContain(words.checking);
    });

    it("opens a published day from the newest-first list and keeps the old rows when dismissed", async () => {
        vi.mocked(loadPersonal).mockResolvedValue({ ...sara, days: [original, improved] });
        const host = document.createElement("div");
        host.className = "your-artifacts";
        host.innerHTML = '<div class="list"><section>Original project</section></div>';
        document.body.appendChild(host);
        stop = mount(host);
        await vi.waitFor(() => expect(host.querySelectorAll(".history button")).toHaveLength(2));
        const rows = host.querySelectorAll<HTMLButtonElement>(".history button");
        expect(rows[0].textContent).toContain("Tuesday quiz");
        rows[1].click();
        await tick();
        expect(text()).toContain(quiz.title);
        expect(host.querySelector(".daily.exclusive")).not.toBeNull();
        click(words.close);
        await tick();
        expect(host.querySelector(".daily.exclusive")).toBeNull();
        expect(text()).toContain("Original project");
    });

    it("drops a team’s old work after membership is revoked on return", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        vi.mocked(loadTeam)
            .mockResolvedValueOnce({
                teamId: "falcon",
                today: tue,
                members: [{ id: "sara", name: "Sara", days: [improved] }],
            })
            .mockRejectedValueOnce(new Error("removed"));
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(text()).toContain(words.recap));
        click(words.library);
        await vi.waitFor(() => expect(text()).toContain("Tuesday quiz"));
        shell.$set({ visible: false });
        await tick();
        shell.$set({ visible: true });
        await vi.waitFor(() => expect(text()).toContain(words.failed));
        expect(text()).not.toContain("Tuesday quiz");
        expect(text()).not.toContain("Monday quiz");
    });

    it("keeps an unsaved note and the last view when a reload on return fails or the panel is hidden", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(document.querySelectorAll(".history button")).toHaveLength(1));
        document.querySelector<HTMLButtonElement>(".history button")?.click();
        await tick();
        const field = document.querySelector("textarea");
        if (!field) throw new Error("Missing note");
        field.value = "Half a thought";
        field.dispatchEvent(new Event("input"));
        await tick();

        vi.mocked(loadPersonal).mockRejectedValue(new Error("offline"));
        window.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => expect(text()).toContain(words.failed));
        expect(document.querySelector("textarea")).toBe(field);
        expect(field.value).toBe("Half a thought");

        shell.$set({ visible: false });
        await tick();
        shell.$set({ visible: true });
        await tick();
        expect(document.querySelector("textarea")).toBe(field);
        expect(field.value).toBe("Half a thought");
    });

    it("keeps an unsaved note on screen across midnight", async () => {
        vi.useFakeTimers({ now: new Date(2026, 11, 15, 23, 59, 0) });
        try {
            vi.mocked(loadPersonal).mockResolvedValue(sara);
            shell = new DailyPublishing({ target: document.body, props: { visible: true } });
            await vi.advanceTimersByTimeAsync(0);
            document.querySelector<HTMLButtonElement>(".history button")?.click();
            await tick();
            const field = document.querySelector("textarea");
            if (!field) throw new Error("Missing note");
            field.value = "Half a thought";
            field.dispatchEvent(new Event("input"));
            await tick();
            await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
            expect(loadPersonal).toHaveBeenCalledTimes(2);
            expect(document.querySelector("textarea")).toBe(field);
            expect(field.value).toBe("Half a thought");
        } finally {
            vi.useRealTimers();
        }
    });

    const tabNames = () => Array.from(document.querySelectorAll("nav button")).map((b) => b.textContent?.trim());
    const falcon = { teamId: "falcon", today: tue, members: [{ id: "sara", name: "Sara", days: [improved] }] };
    const never = () =>
        new Promise<Personal>(() => {
            /* never answers */
        });

    // With and without something to fill Discover: the two tab rules are independent.
    describe.each([
        { shellName: "a shell with no Discover", Shell: DailyPublishing, discover: false },
        { shellName: "a shell with Discover", Shell: DiscoverFilled, discover: true },
    ])("Library tab in $shellName", ({ Shell, discover }) => {
        const open = () => new Shell({ target: document.body, props: { visible: true } }) as DailyPublishing;
        const without = () => (discover ? [words.discover, words.yours] : [words.yours]);
        const withLibrary = () =>
            discover ? [words.discover, words.library, words.yours] : [words.library, words.yours];

        it("is offered only to a confirmed member: not a visitor, not someone with no team, not while pending or failed", async () => {
            // A visitor: signed out, nothing is even asked
            account.signedIn = false;
            shell = open();
            await tick();
            expect(tabNames()).toEqual(without());
            expect(loadPersonal).not.toHaveBeenCalled();
            shell.$destroy();

            account.signedIn = true;
            vi.mocked(loadPersonal).mockResolvedValue({ ...sara, teams: [] });
            shell = open();
            await vi.waitFor(() => expect(text()).toContain(words.recap));
            expect(tabNames()).toEqual(without());
            shell.$destroy();

            vi.mocked(loadPersonal).mockImplementation(never);
            shell = open();
            await tick();
            expect(tabNames()).toEqual(without());
            shell.$destroy();

            vi.mocked(loadPersonal).mockRejectedValue(new Error("down"));
            shell = open();
            await vi.waitFor(() => expect(text()).toContain(words.failed));
            expect(tabNames()).toEqual(without());
            shell.$destroy();

            vi.mocked(loadPersonal).mockResolvedValue(sara);
            vi.mocked(loadTeam).mockResolvedValue(falcon);
            shell = open();
            await vi.waitFor(() => expect(tabNames()).toEqual(withLibrary()));
            click(words.library);
            await vi.waitFor(() => expect(text()).toContain("Tuesday quiz"));
        });

        it("is taken away, with everything of the team, from a member who loses the team while it is open", async () => {
            vi.mocked(loadPersonal).mockResolvedValue(sara);
            vi.mocked(loadTeam).mockResolvedValue(falcon);
            shell = open();
            await vi.waitFor(() => expect(tabNames()).toContain(words.library));
            click(words.library);
            await vi.waitFor(() => expect(text()).toContain("Tuesday quiz"));

            vi.mocked(loadPersonal).mockResolvedValue({ ...sara, teams: [] });
            window.dispatchEvent(new Event("focus"));
            await vi.waitFor(() => expect(text()).toContain(words.recap));
            expect(tabNames()).toEqual(without());
            expect(document.querySelector("nav button.picked")?.textContent?.trim()).toBe(words.yours);
            expect(text()).not.toContain("Tuesday quiz");
            expect(text()).not.toContain("Falcon Studio");
        });
    });

    it("keeps the same Library rule in Arabic, right to left", async () => {
        (locale as unknown as Writable<string>).set("ar-SA");
        const arabic = wordsFor("ar-SA");
        vi.mocked(loadPersonal).mockResolvedValue({ ...sara, teams: [] });
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(text()).toContain(arabic.recap));
        expect(tabNames()).toEqual([arabic.yours]);
        shell.$destroy();

        vi.mocked(loadPersonal).mockResolvedValue(sara);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(tabNames()).toEqual([arabic.library, arabic.yours]));
        expect(document.querySelector(".daily")?.getAttribute("dir")).toBe("rtl");
    });

    it("does not trust the earlier answer on return to the window, and a share does not doubt it", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        vi.mocked(loadTeam).mockResolvedValue(falcon);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(tabNames()).toContain(words.library));
        click(words.library);
        await vi.waitFor(() => expect(text()).toContain("Tuesday quiz"));

        let answer: (me: Personal) => void = () => undefined;
        vi.mocked(loadPersonal).mockReturnValue(
            new Promise<Personal>((resolve) => {
                answer = resolve;
            })
        );
        window.dispatchEvent(new Event("focus"));
        await tick();
        expect(tabNames()).not.toContain(words.library);
        expect(text()).not.toContain("Tuesday quiz");
        answer(sara);
        await vi.waitFor(() => expect(tabNames()).toContain(words.library));

        vi.mocked(loadPersonal).mockImplementation(never);
        void shell.shared({ destination: "team", team: "Falcon Studio", open: vi.fn() });
        await tick();
        expect(tabNames()).toContain(words.library);
    });

    it("shows no Discover tab until something fills it", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await tick();
        const tabs = Array.from(document.querySelectorAll("nav button")).map((b) => b.textContent?.trim());
        expect(tabs).toEqual([words.library, words.yours]);
    });

    it("speaks the loaded language in every locale the game ships", () => {
        for (const locale of locales) {
            loadLocale(locale);
            const spoken = wordsFor(locale);
            expect(Object.keys(spoken).sort()).toEqual(Object.keys(words).sort());
            if (locale !== "en-US") expect(spoken.retry, locale).not.toBe(words.retry);
        }
    });

    it("covers week boundaries and Arabic receipts", () => {
        expect(weekFor("2027-01-01")[0]).toBe("2026-12-28");
        expect(receipt({ destination: "team", team: "فريق", open: vi.fn() }, wordsFor("ar-SA")).line).toContain("فريق");
    });
});
