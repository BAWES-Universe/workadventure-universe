import { tick } from "svelte";
import { get, type writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import LL, { setLocale } from "../../../../i18n/i18n-svelte";
import { chatTime } from "../../Components/Room/MessageTime";
import BrickJobsCard from "../BrickJobsCard.svelte";
import { allJobs, parseBrickComputer, type BrickComputerView } from "../Computer/BrickComputer";
import { rowLine } from "../Computer/ComputerJobWords";
import { brickComputers } from "../Computer/BrickComputerStore";

const controls = vi.hoisted(() => ({ stop: vi.fn(), follow: vi.fn(), open: vi.fn() }));
vi.mock("../Computer/BrickComputerStore", async () => {
    const { writable: store } = await import("svelte/store");
    return {
        brickComputers: store(new Map()),
        followBrickComputer: (id: string) => {
            controls.follow(id);
            return controls.stop;
        },
    };
});
vi.mock("../Computer/OpenComputerJobs", () => ({ openComputerJobs: controls.open }));

const brick = { id: "sun", name: "Sun" };
const stamp = Date.parse("2026-12-17T07:42:00Z");
const view = (stepDone = 2) =>
    parseBrickComputer({
        computer: {
            available: true,
            on: true,
            machine: "working",
            job: { id: "one", title: "Restaurant", status: "running", stepDone, stepTotal: 5 },
            queued: [
                { id: "pause", title: "Trip", status: "queued", queuedFor: "paused", pausedWhy: "person" },
                { id: "two", title: "Visa form", status: "queued", queuedFor: "turn" },
            ],
        },
    })!;
const store = brickComputers as ReturnType<typeof writable<Map<string, BrickComputerView>>>;
let host: HTMLElement;
let card: BrickJobsCard | undefined;
const mount = (live: boolean) => new BrickJobsCard({ target: host, props: { brick, stamp, live } });
const words = () => host.textContent?.replace(/\s+/g, " ").trim() ?? "";
const click = () => host.querySelector("button")!.click();

beforeEach(() => {
    vi.clearAllMocks();
    loadLocale("en-US");
    setLocale("en-US");
    host = document.createElement("div");
    document.body.appendChild(host);
    store.set(new Map([[brick.id, view()]]));
});
afterEach(() => {
    card?.$destroy();
    host.remove();
});

describe("a Brick's jobs in chat", () => {
    it("uses the sheet's exact row text and order and opens only this Brick's sheet", async () => {
        card = mount(true);
        expect(controls.follow).toHaveBeenCalledWith(brick.id);
        expect(words()).toContain("On my computer");
        expect(Array.from(host.querySelectorAll("strong"), (el) => el.textContent)).toEqual([
            "Restaurant",
            "Visa form",
            "Trip",
        ]);
        for (const job of allJobs(view())) expect(words()).toContain(rowLine(get(LL), view(), job));
        expect(words()).toContain("Working · step 2 of 5");
        expect(words()).toContain("Next in line");
        expect(host.querySelectorAll("button")).toHaveLength(1);
        click();
        expect(controls.open).toHaveBeenCalledWith(brick);
        store.set(new Map([[brick.id, view(3)]]));
        await tick();
        expect(words()).toContain("step 3 of 5");
        expect(words()).not.toContain("step 2");
        expect(controls.follow).toHaveBeenCalledTimes(1);
    });
    it("folds the older card to its own time and link and releases live updates", async () => {
        card = mount(true);
        card.$set({ live: false });
        await tick();
        expect(controls.stop).toHaveBeenCalledTimes(1);
        expect(words()).toBe(`Jobs at ${chatTime(new Date(stamp), "en-US")} · Open jobs`);
        store.set(new Map([[brick.id, view(4)]]));
        await tick();
        expect(host.querySelector("strong")).toBeNull();
        click();
        expect(controls.open).toHaveBeenCalledWith(brick);
    });
    it("has no polling for old cards and never draws a previous Brick's rows", async () => {
        card = mount(false);
        expect(controls.follow).not.toHaveBeenCalled();
        card.$set({ live: true });
        await tick();
        expect(words()).toContain("Restaurant");
        const other = { id: "moon", name: "Moon" };
        card.$set({ brick: other });
        await tick();
        expect(words()).not.toContain("Restaurant");
        expect(controls.follow).toHaveBeenLastCalledWith(other.id);
        click();
        expect(controls.open).toHaveBeenCalledWith(other);
        card.$destroy();
        card = undefined;
        expect(controls.stop).toHaveBeenCalledTimes(2);
    });
    it("keeps the open browser row in the selected language", async () => {
        const current = view();
        current.job = { ...current.job!, kind: "browser", status: "waiting", control: "person" };
        store.set(new Map([[brick.id, current]]));
        card = mount(true);
        expect(words()).toContain("You're using it · counts as computer time");
        loadLocale("ar-SA");
        setLocale("ar-SA");
        await tick();
        expect(words()).toContain("أنت تستخدمه · يُحتسب من وقت الكمبيوتر");
        expect(words()).not.toContain("You're using it");
    });
    it("renders Arabic headings, row states, progress and folded labels", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        card = mount(true);
        expect(host.querySelector("[dir=rtl]")).not.toBeNull();
        expect(words()).toContain("على حاسوبي");
        expect(words()).toContain("قيد التنفيذ · الخطوة 2 من 5");
        expect(words()).toContain("التالية في قائمة الانتظار");
        expect(words()).toContain("فتح المهام");
        card.$set({ live: false });
        await tick();
        expect(words()).toContain("المهام في ");
        expect(words()).not.toMatch(/Jobs|Open|Restaurant/);
    });
});
