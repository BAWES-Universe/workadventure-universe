import { tick } from "svelte";
import { writable } from "svelte/store";
import { expect, it } from "vitest";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import BotStepsLine from "../BotStepsLine.svelte";
import type { BotSteps } from "../BotSteps";

it("translates the running check without changing App details or a finished summary", async () => {
    const target = document.createElement("div");
    const line = "Checking whether it ran";
    const state: BotSteps = {
        state: "working",
        line,
        startedAt: Date.now(),
        steps: [{ doing: line, done: "Used Petal", state: "running", again: false, detail: line }],
    };
    const steps = writable(state);
    loadLocale("en-US");
    setLocale("en-US");
    const component = new BotStepsLine({ target, props: { steps } });
    try {
        const live = () => target.querySelector(".bot-steps-now")?.textContent;
        expect(live()).toBe(line);
        loadLocale("ar-SA");
        setLocale("ar-SA");
        await tick();
        expect(live()).toBe("جارٍ التحقق مما إذا تم التنفيذ");
        expect(target.querySelector("small")?.textContent).toBe(line);
        steps.set({ ...state, state: "done", steps: [{ ...state.steps[0], state: "done" }] });
        await tick();
        expect(target.textContent).toContain("Used Petal");
        expect(target.textContent).not.toContain("جارٍ التحقق");
    } finally {
        component.$destroy();
        setLocale("en-US");
    }
});
