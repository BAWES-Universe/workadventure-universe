import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import type * as SvelteRuntime from "svelte";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

import type { AnswersCard } from "@workadventure/shared-utils/src/AnswerSetting";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BotAnswersCard from "../BotAnswersCard.svelte";

const card: AnswersCard = {
    v: 1,
    length: "full",
    topic: "travel",
    before: { length: "match", topics: [] },
    after: { length: "match", topics: [{ topic: "travel", length: "full" }] },
    state: "set",
};

describe("the card of a change to how much a Brick says", () => {
    let component: { $destroy(): void } | undefined;
    const target = document.createElement("div");

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        document.body.appendChild(target);
    });
    afterEach(() => {
        component?.$destroy();
        component = undefined;
    });

    it("names the subject, sends one Undo, and says once it was taken back", async () => {
        const answers = writable<AnswersCard | undefined>(card);
        const undo = vi.fn(() => Promise.resolve());
        component = new BotAnswersCard({ target, props: { answers, undo } });
        expect(target.textContent).toContain("Travel answers: detailed");
        const button = target.querySelector<HTMLButtonElement>('[data-testid="botAnswersUndo"]');
        button?.click();
        button?.click();
        await tick();
        expect(undo).toHaveBeenCalledTimes(1);
        expect(button?.disabled).toBe(true);
        answers.set({ ...card, state: "undone" });
        await tick();
        expect(target.querySelector('[data-testid="botAnswersUndo"]')).toBeNull();
        expect(target.querySelector('[data-testid="botAnswersState"]')?.textContent?.trim()).toBe("Undone");
    });

    it("says when Undo changed nothing, and can be tapped again", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const undo = vi.fn(() => Promise.reject(new Error("offline")));
        component = new BotAnswersCard({ target, props: { answers: writable<AnswersCard | undefined>(card), undo } });
        const button = target.querySelector<HTMLButtonElement>('[data-testid="botAnswersUndo"]');
        button?.click();
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        await tick();
        expect(target.querySelector('[data-testid="botAnswersFailed"]')?.textContent?.trim()).toBe(
            "Couldn't undo. Try again."
        );
        expect(button?.disabled).toBe(false);
    });

    it("an earlier tap that fails late says nothing about the one now being waited for", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const failures: Array<(error: Error) => void> = [];
        const undo = vi.fn(
            () =>
                new Promise<void>((_resolve, reject) => {
                    failures.push(reject);
                })
        );
        component = new BotAnswersCard({ target, props: { answers: writable<AnswersCard | undefined>(card), undo } });
        const button = target.querySelector<HTMLButtonElement>('[data-testid="botAnswersUndo"]');
        button?.click();
        // Nothing back in time: the card offers it again, and it is tapped again
        await vi.advanceTimersByTimeAsync(8000);
        button?.click();
        await tick();
        failures[0](new Error("offline"));
        await vi.advanceTimersByTimeAsync(0);
        expect(button?.disabled).toBe(true);
        expect(target.querySelector('[data-testid="botAnswersFailed"]')).toBeNull();
        vi.useRealTimers();
    });

    it("names a choice for everything, and one that was changed again since has no button", async () => {
        const answers = writable<AnswersCard | undefined>({ ...card, topic: undefined, length: "match" });
        component = new BotAnswersCard({ target, props: { answers, undo: () => Promise.resolve() } });
        expect(target.textContent).toContain("Answers: match me");
        answers.set({ ...card, state: "changed" });
        await tick();
        expect(target.textContent).toContain("Changed again since");
        expect(target.querySelector("button")).toBeNull();
    });
});
