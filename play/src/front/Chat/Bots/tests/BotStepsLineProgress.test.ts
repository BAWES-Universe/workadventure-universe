/**
 * Never silent while a bot makes something long (#2346): the line says it is thinking or which part it writes, Stop is
 * the asker's, a file in parts has a card that can't be opened, and an unfinished one can be finished.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { readable } from "svelte/store";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BotStepsLine from "../BotStepsLine.svelte";
import { parseBotSteps, workKindOf, type BotSteps } from "../BotSteps";
import { BOT_REPLY_CONTEXT, type BotReplyActions } from "../botReply";

loadLocale("en-US");
loadLocale("ar-SA");

const NOW = 1_700_000_000_000;
const build = (id: string, done: number, state = "building") => ({
    id,
    title: "Tap game",
    kind: "app",
    done,
    total: 4,
    state,
});
const field = (extra: Record<string, unknown>) =>
    parseBotSteps({
        v: 1,
        state: "working",
        line: "",
        startedAt: NOW - 154_000,
        steps: [],
        askedBy: 7,
        replyId: "reply-a",
        ...extra,
    })!;

describe("the steps line while a bot thinks or writes in parts", () => {
    let target: HTMLElement;
    let mounted: Array<{ $destroy(): void }> = [];
    let actions: BotReplyActions;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        setLocale("en-US");
        target = document.createElement("div");
        document.body.appendChild(target);
        actions = {
            isMine: (askedBy) => askedBy === 7,
            stop: vi.fn(() => Promise.resolve()),
            say: vi.fn(() => Promise.resolve()),
            named: false,
        };
    });
    afterEach(() => {
        mounted.forEach((component) => component.$destroy());
        mounted = [];
        target.remove();
        vi.useRealTimers();
    });

    function mount(steps: BotSteps, context: BotReplyActions = actions) {
        const at = document.createElement("div");
        target.appendChild(at);
        mounted.push(
            new BotStepsLine({
                target: at,
                props: { steps: readable<BotSteps | undefined>(steps), botName: "Scout" },
                context: new Map([[BOT_REPLY_CONTEXT, context]]),
            })
        );
        return at;
    }
    const find = (at: HTMLElement, id: string) => at.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    it("says it is thinking, how long, and after half a minute that it can take a while", async () => {
        const at = mount(field({ now: { what: "thinking", since: NOW - 12_000 } }));
        expect(at.textContent).toContain("Thinking…");
        expect(at.querySelector('[role="timer"]')?.textContent).toBe("0:12");
        expect(at.textContent).not.toContain("This can take a few minutes");
        await vi.advanceTimersByTimeAsync(20_000);
        expect(at.textContent).toContain("This can take a few minutes");
        expect(at.textContent).not.toContain("done");
    });

    it("names the part it writes and draws a card that can't be opened", () => {
        const at = mount(field({ build: build("draft-a", 1) }));
        expect(at.textContent).toContain("Writing part 2 of 4");
        const card = find(at, "botStepsBuild")!;
        expect(card.textContent).toContain("Tap game");
        expect(card.textContent).toContain("Still being built · 1 of 4 done");
        expect(card.querySelector("button")).toBeNull();
        expect(find(at, "botStepsFinish")).toBeNull();
    });

    it("has no card before the first part is saved", () => {
        const at = mount(field({ build: build("draft-b", 0) }));
        expect(at.textContent).toContain("Writing part 1 of 4");
        expect(find(at, "botStepsBuild")).toBeNull();
    });

    it("offers Stop to the person who asked only, and says it is stopping", async () => {
        const other = mount(field({ now: { what: "thinking", since: NOW }, askedBy: 8 }));
        expect(find(other, "botStepsStop")).toBeNull();

        const at = mount(field({ now: { what: "thinking", since: NOW } }));
        find(at, "botStepsStop")!.click();
        await tick();
        expect(actions.stop).toHaveBeenCalledTimes(1);
        expect(actions.stop).toHaveBeenCalledWith("reply-a");
        expect(at.textContent).toContain("Stopping…");
        expect((find(at, "botStepsStop") as HTMLButtonElement).disabled).toBe(true);
        // Nothing answered: it can be tapped again
        await vi.advanceTimersByTimeAsync(15_000);
        expect(at.textContent).toContain("Couldn't stop it. Try again.");
        expect((find(at, "botStepsStop") as HTMLButtonElement).disabled).toBe(false);
    });

    it("offers no Stop while an ordinary tool runs, and one while an artifact is made", () => {
        const running = { doing: "Searching", done: "Searched", state: "running" };
        const tool = mount(field({ line: "Searching", steps: [running] }));
        expect(find(tool, "botStepsStop")).toBeNull();
        expect(tool.textContent).toContain("0 of 1 done");
        const making = mount(field({ line: "Making an artifact", steps: [running], making: "new" }));
        expect(find(making, "botStepsStop")).not.toBeNull();
    });

    it("keeps what was stopped, and finishes it with a message of the person's", async () => {
        const at = mount(
            field({ state: "stopped", byPerson: true, tookMs: 171_000, build: build("draft-c", 2, "unfinished") })
        );
        expect(at.textContent).toContain("Stopped after 2m 51s");
        expect(at.textContent).toContain("Not finished · 2 of 4 done");
        const button = find(at, "botStepsFinish") as HTMLButtonElement;
        button.click();
        button.click();
        await tick();
        expect(actions.say).toHaveBeenCalledTimes(1);
        expect(actions.say).toHaveBeenCalledWith("Please finish Tap game.");
        expect(button.disabled).toBe(true);
    });

    it("names the bot in a bubble", () => {
        const named = { ...actions, named: true };
        const at = mount(field({ state: "done", tookMs: 182_000, build: build("draft-d", 2, "unfinished") }), named);
        expect(at.textContent).toContain("Couldn't finish · 3m 2s");
        find(at, "botStepsFinish")!.click();
        expect(named.say).toHaveBeenCalledWith("Scout, please finish Tap game.");
    });

    it("gives an older card's place to the newer line about the same file, also once it is saved", async () => {
        const older = mount(field({ state: "done", tookMs: 1000, build: build("draft-e", 2, "unfinished") }));
        expect(find(older, "botStepsBuild")).not.toBeNull();
        mount(field({ state: "done", tookMs: 1000, startedAt: NOW, build: build("draft-e", 4, "done") }));
        await tick();
        expect(find(older, "botStepsBuild")).toBeNull();
        expect(find(older, "botStepsFinish")).toBeNull();
    });

    it("folds to how long it thought, with a row for it among what it did", async () => {
        const thought = mount(field({ state: "done", line: "Thought for 48 s", thoughtMs: 48_000, tookMs: 50_000 }));
        expect(thought.textContent).toContain("Thought for 48s");
        const made = mount(
            field({
                state: "done",
                line: "Made an artifact",
                thoughtMs: 48_000,
                tookMs: 228_000,
                steps: [{ doing: "Making an artifact", done: "Made an artifact", state: "done" }],
            })
        );
        expect(made.textContent).toContain("Made an artifact");
        expect(made.textContent).toContain("3m 48s");
        find(made, "botStepsSummary")!.click();
        await tick();
        const rows = [...made.querySelectorAll('[data-testid="botStepItem"]')].map((row) => row.textContent);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toContain("Thought");
        expect(rows[0]).toContain("48s");
    });

    it("speaks Arabic", () => {
        setLocale("ar-SA");
        const at = mount(field({ build: build("draft-f", 1) }));
        expect(at.textContent).toContain("جارٍ كتابة الجزء 2 من 4");
        expect(at.textContent).toContain("قيد الإنشاء · تم 1 من 4");
        expect(find(at, "botStepsStop")?.textContent).toBe("إيقاف");
    });

    it("shows no writing emoji while the bot thinks", () => {
        expect(workKindOf(field({ now: { what: "thinking", since: NOW } }))).toBeUndefined();
        expect(workKindOf(field({ now: { what: "working", since: NOW } }))).toBe("write");
    });
});
