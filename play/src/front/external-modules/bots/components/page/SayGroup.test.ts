import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { BotData } from "../../types";
import SayGroup from "./SayGroup.svelte";

const bot = (answerLength?: "short" | "any") =>
    ({
        id: "b1",
        name: "Brick",
        characterTexture: "",
        behaviorConfig: { showToolCalls: false, ...(answerLength ? { answerLength } : {}) },
        chatInstructions: "Be kind.",
    } as unknown as BotData);

function open(of: BotData) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onChange = vi.fn();
    new SayGroup({ target, props: { bot: of, open: true, onToggle: () => {}, onChange } });
    const pill = (id: string) => target.querySelector(`[data-testid=${id}]`) as HTMLButtonElement;
    return { target, onChange, short: () => pill("bot-answer-short"), any: () => pill("bot-answer-any") };
}

describe("answer length on the Personality group", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("shows a Brick that never had the setting as any length, and saves Short when picked, keeping the rest", async () => {
        const page = open(bot());
        await tick();
        expect(page.any().getAttribute("aria-checked")).toBe("true");
        expect(page.short().getAttribute("aria-checked")).toBe("false");
        page.short().click();
        expect(page.onChange).toHaveBeenCalledWith(
            expect.objectContaining({ behaviorConfig: { showToolCalls: false, answerLength: "short" } }),
            false
        );
    });

    it("shows a short Brick with what short means, and saves nothing for the choice already picked", async () => {
        const page = open(bot("short"));
        await tick();
        expect(page.short().getAttribute("aria-checked")).toBe("true");
        expect(page.target.textContent).toContain("Warnings and costs are never cut");
        page.short().click();
        expect(page.onChange).not.toHaveBeenCalled();
    });
});
