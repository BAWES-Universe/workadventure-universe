import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";
import { wordsFor } from "../../../i18n/dailyPublishing";
import { type Personal, loadPersonal, loadTeam } from "./api";
import { monthGrid, moveMonth, weekFor, receipt } from "./calendar";
import { mount } from "./window";
import DailyPublishing from "./DailyPublishing.svelte";

vi.mock("../../../i18n/i18n-svelte", () => ({ locale: readable("en-US") }));
vi.mock("../../Connection/LocalUserStore", () => ({ localUserStore: { isLogged: () => true } }));
vi.mock("../../Stores/CoWebsiteStore", () => ({ activeCoWebsiteStore: readable({ artifactId: "quiz" }) }));
vi.mock("../chatArtifactsList", () => ({
    yourArtifactsList: () => readable({ artifacts: [{ id: "quiz", title: "Quiz" }] }),
}));
vi.mock("./api", () => ({ loadPersonal: vi.fn(), loadTeam: vi.fn() }));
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
        click(words.close);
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
        expect(tabs()).toEqual([words.discover, words.yours]);
        await vi.waitFor(() => expect(tabs()).toContain(words.library));
        click(words.library);
        await tick();
        shell.$set({ visible: false });
        await tick();
        shell.$set({ visible: true });
        await vi.waitFor(() => expect(text()).toContain(words.recap));
        expect(tabs()).toEqual([words.discover, words.yours]);
        expect(document.querySelector('nav [aria-pressed="true"]')?.textContent).toBe(words.yours);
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
        stop = mount(host);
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
});
