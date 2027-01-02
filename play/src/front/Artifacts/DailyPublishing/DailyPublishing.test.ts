import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { readable, type Writable } from "svelte/store";
import { locale } from "../../../i18n/i18n-svelte";
import { wordsFor } from "../../../i18n/dailyPublishing";
import { locales } from "../../../i18n/i18n-util";
import { loadLocale } from "../../../i18n/i18n-util.sync";
import { type Personal, loadPersonal, loadTeam } from "./api";
import { monthGrid, moveMonth, weekFor, receipt } from "./calendar";
import { mount } from "./window";
import { doneToday } from "./doneToday";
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
vi.mock("../../../i18n/i18n-svelte", async () => {
    const { writable } = await import("svelte/store");
    return { locale: writable("en-US") };
});
const account = vi.hoisted(() => ({ signedIn: true }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: { isLogged: () => account.signedIn, getAuthToken: () => null },
}));
vi.mock("../../Stores/CoWebsiteStore", () => ({ activeCoWebsiteStore: readable({ artifactId: "quiz" }) }));
vi.mock("../chatArtifactsList", () => ({
    yourArtifactsList: () => readable({ artifacts: [{ id: "quiz", title: "Quiz" }] }),
}));
vi.mock("./api", () => ({ loadPersonal: vi.fn(), loadTeam: vi.fn() }));
// Your own page offers Edit only where Orbit opens; the module that opens it reaches much of the game
vi.mock("../../external-modules/admin-api/index", () => ({ canOpenOrbit: () => false, openOrbitPage: vi.fn() }));
// The Discover maker page in this window reads Orbit's address from the game's settings (window.env in the browser)
vi.mock("../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.example/" }));

const quiz = { artifactId: "quiz", version: 1, title: "Monday quiz", kind: "app", makerName: "Sam" };
const mon = "2026-12-14";
const tue = "2026-12-15";
const original = { date: mon, items: [quiz] };
const improved = { date: tue, items: [{ ...quiz, version: 2, title: "Tuesday quiz" }] };
const sara: Personal = {
    today: tue,
    doneToday: false,
    streak: 1,
    points: null,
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

    it("distinguishes sharing, personal credit and delayed discovery, including across midnight", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        const open = vi.fn();
        const team = { destination: "team" as const, team: "Falcon Studio", open };
        await shell.shared(team);
        await tick();
        expect(text()).toContain("Added to Falcon Studio");
        expect(text()).not.toContain(words.done);
        click(words.there);
        expect(open).toHaveBeenCalledOnce();
        vi.mocked(loadPersonal).mockResolvedValue({ ...sara, doneToday: true, days: [original, improved] });
        await shell.shared(team, tue);
        await tick();
        expect(text()).toContain(words.done);
        click(words.view);
        await shell.shared({ destination: "discover", listed: false, open });
        await tick();
        expect(text()).toContain(words.checking);
        expect(text()).not.toContain(words.listed);
        expect(text()).toContain(words.done);
        vi.mocked(loadPersonal).mockResolvedValue({ ...sara, today: "2026-12-16", days: [original, improved] });
        await shell.shared({ destination: "discover", listed: true, open }, tue);
        await tick();
        expect(text()).toContain(words.listed);
        expect(text()).not.toContain(words.done);
    });

    it("opens a historical day inside the existing list and keeps the old rows when dismissed", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        const host = document.createElement("div");
        host.className = "your-artifacts";
        host.innerHTML = '<div class="list"><section>Original project</section></div>';
        document.body.appendChild(host);
        stop = mount(host);
        await vi.waitFor(() => expect(host.querySelectorAll("button.published")).toHaveLength(1));
        host.querySelector<HTMLButtonElement>("button.published")?.click();
        await tick();
        expect(text()).toContain(quiz.title);
        expect(host.querySelector(".daily.exclusive")).not.toBeNull();
        // The tapped day is gone: the keyboard is on the way back, so Escape closes the day and not the window
        await vi.waitFor(() =>
            expect(document.activeElement).toBe(document.querySelector('[data-testid="savedBack"]'))
        );
        document.querySelector<HTMLButtonElement>('[data-testid="savedBack"]')?.click();
        await tick();
        expect(host.querySelector(".daily.exclusive")).toBeNull();
        expect(text()).toContain("Original project");
    });

    it("shows Library only for confirmed membership and falls back to Yours if it ends", async () => {
        vi.mocked(loadPersonal)
            .mockResolvedValueOnce(sara)
            .mockResolvedValue({ ...sara, teams: [] });
        vi.mocked(loadTeam).mockResolvedValue({ teamId: "falcon", today: tue, members: [] });
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        const tabs = () => Array.from(document.querySelectorAll("nav button"), (button) => button.textContent);
        // Mounted on its own, nothing fills Discover, so it has no tab.
        expect(tabs()).toEqual([words.yours]);
        await vi.waitFor(() => expect(tabs()).toContain(words.library));
        click(words.library);
        await tick();
        shell.$set({ visible: false });
        await tick();
        shell.$set({ visible: true });
        await vi.waitFor(() => expect(text()).toContain(words.recap));
        expect(tabs()).toEqual([words.yours]);
        expect(document.querySelector('nav [aria-current="page"]')?.textContent).toBe(words.yours);
    });

    it("drops a team’s old work after membership is revoked on return", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        vi.mocked(loadTeam)
            .mockResolvedValueOnce({
                teamId: "falcon",
                today: tue,
                members: [{ id: "sara", name: "Sara", days: [improved], points: null, streak: 1 }],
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

    const tabNames = () => Array.from(document.querySelectorAll("nav button")).map((b) => b.textContent?.trim());
    const falcon = {
        teamId: "falcon",
        today: tue,
        members: [{ id: "sara", name: "Sara", days: [improved], points: null, streak: 1 }],
    };

    it("offers Library only to a confirmed member: not a visitor, not someone with no team, not while the answer is pending or has failed", async () => {
        // A visitor: signed out, nothing is even asked
        account.signedIn = false;
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await tick();
        expect(tabNames()).toEqual([words.yours]);
        expect(loadPersonal).not.toHaveBeenCalled();
        shell.$destroy();

        // Signed in, in no team
        account.signedIn = true;
        vi.mocked(loadPersonal).mockResolvedValue({ ...sara, teams: [] });
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(text()).toContain(words.recap));
        expect(tabNames()).toEqual([words.yours]);
        shell.$destroy();

        // Not confirmed yet: nothing offered while the answer is on its way
        vi.mocked(loadPersonal).mockReturnValue(
            new Promise<Personal>(() => {
                /* never answers */
            })
        );
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await tick();
        expect(tabNames()).toEqual([words.yours]);
        shell.$destroy();

        // The answer failed: not a member as far as anyone can tell
        vi.mocked(loadPersonal).mockRejectedValue(new Error("down"));
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(text()).toContain(words.failed));
        expect(tabNames()).toEqual([words.yours]);
        shell.$destroy();

        // A member of a team: Library too, and the team’s activity is there
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        vi.mocked(loadTeam).mockResolvedValue(falcon);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(tabNames()).toEqual([words.library, words.yours]));
        click(words.library);
        await vi.waitFor(() => expect(text()).toContain("Tuesday quiz"));
    });

    it("the same in Arabic: no Library for a visitor or for someone with no team, and it appears, on the right, for a member", async () => {
        (locale as unknown as Writable<string>).set("ar-SA");
        const arabic = wordsFor("ar-SA");
        account.signedIn = false;
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await tick();
        expect(tabNames()).toEqual([arabic.yours]);
        shell.$destroy();

        account.signedIn = true;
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

    it("a member who loses the team while Library is open is taken back to Yours, with nothing of the team left on the screen", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        vi.mocked(loadTeam).mockResolvedValue(falcon);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(tabNames()).toContain(words.library));
        click(words.library);
        await vi.waitFor(() => expect(text()).toContain("Tuesday quiz"));
        shell.$set({ visible: false });
        await tick();
        // Nothing is offered while the window is closed and the answer is not in
        expect(tabNames()).not.toContain(words.library);
        vi.mocked(loadPersonal).mockResolvedValue({ ...sara, teams: [] });
        shell.$set({ visible: true });
        await vi.waitFor(() => expect(text()).toContain(words.recap));
        expect(tabNames()).toEqual([words.yours]);
        expect(document.querySelector("nav button.picked")?.textContent?.trim()).toBe(words.yours);
        expect(text()).not.toContain("Tuesday quiz");
        expect(text()).not.toContain("Falcon Studio");
    });

    it("a reopened window does not trust the earlier answer, and a return that says no team takes Library away", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        vi.mocked(loadTeam).mockResolvedValue(falcon);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(tabNames()).toContain(words.library));
        click(words.library);
        await vi.waitFor(() => expect(text()).toContain("Tuesday quiz"));

        // Closed and opened again, and the answer is slow
        let answer: (me: Personal) => void = () => undefined;
        vi.mocked(loadPersonal).mockReturnValue(
            new Promise<Personal>((resolve) => {
                answer = resolve;
            })
        );
        shell.$set({ visible: false });
        await tick();
        shell.$set({ visible: true });
        await tick();
        expect(loadPersonal).toHaveBeenCalledTimes(2);
        expect(tabNames()).not.toContain(words.library);
        expect(text()).not.toContain("Tuesday quiz");
        answer(sara);
        await vi.waitFor(() => expect(tabNames()).toContain(words.library));

        // Removed from the team meanwhile: coming back to the window finds out
        vi.mocked(loadPersonal).mockResolvedValue({ ...sara, teams: [] });
        window.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => expect(tabNames()).toEqual([words.yours]));
        expect(text()).not.toContain("Tuesday quiz");
    });

    it("keeps an unsaved note and the last view when a reload on return fails or the panel is hidden", async () => {
        vi.mocked(loadPersonal).mockResolvedValue(sara);
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(document.querySelectorAll("button.published")).toHaveLength(1));
        document.querySelector<HTMLButtonElement>("button.published")?.click();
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
            document.querySelector<HTMLButtonElement>("button.published")?.click();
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

    it("never announces completion from a different project or a previous award", async () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        host.innerHTML = '<button data-testid="artifactShare"></button>';
        vi.mocked(loadPersonal)
            .mockResolvedValueOnce(sara)
            .mockResolvedValueOnce({
                ...sara,
                doneToday: true,
                days: [{ date: tue, items: [{ ...quiz, artifactId: "other" }] }],
            });
        stop = doneToday(host);
        host.insertAdjacentHTML(
            "beforeend",
            '<div data-testid="artifactReceipt"><span class="receipt-msg">Published</span></div>'
        );
        await vi.waitFor(() => expect(loadPersonal).toHaveBeenCalledTimes(2));
        expect(text()).not.toContain(words.done);
    });

    it("covers local leap days, week boundaries and Arabic receipts", () => {
        expect(monthGrid("2024-02").pop()).toBe("2024-02-29");
        expect(moveMonth("2026-12", 1)).toBe("2027-01");
        expect(weekFor("2027-01-01")[0]).toBe("2026-12-28");
        expect(receipt({ destination: "team", team: "فريق", open: vi.fn() }, false, wordsFor("ar-SA")).line).toContain(
            "فريق"
        );
    });

    it("keeps the Library tab and its work while a reload on window focus runs or fails", async () => {
        vi.mocked(loadPersonal).mockResolvedValueOnce(sara);
        vi.mocked(loadTeam).mockResolvedValue({
            teamId: "falcon",
            today: tue,
            members: [{ id: "sara", name: "Sara", days: [improved], points: null, streak: 1 }],
        });
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        const tabs = () => Array.from(document.querySelectorAll("nav button"), (button) => button.textContent);
        await vi.waitFor(() => expect(tabs()).toContain(words.library));
        click(words.library);
        await vi.waitFor(() => expect(text()).toContain("Tuesday quiz"));
        let fail: (reason: Error) => void = () => undefined;
        vi.mocked(loadPersonal).mockReturnValueOnce(
            new Promise((_, reject) => {
                fail = reject;
            })
        );
        window.dispatchEvent(new Event("focus"));
        await tick();
        expect(loadPersonal).toHaveBeenCalledTimes(2);
        expect(tabs()).toContain(words.library);
        expect(text()).toContain("Tuesday quiz");
        fail(new Error("offline"));
        await vi.waitFor(() => expect(text()).toContain(words.failed));
        expect(document.querySelector('nav [aria-current="page"]')?.textContent).toBe(words.library);
        expect(text()).toContain("Tuesday quiz");
    });
});
