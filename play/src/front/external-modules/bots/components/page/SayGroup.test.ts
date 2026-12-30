import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { BotData } from "../../types";
import SayGroup from "./SayGroup.svelte";

const bot = (answerLength?: "match" | "short" | "full" | "any") =>
    ({
        id: "b1",
        name: "Scout",
        characterTexture: "",
        behaviorConfig: { showToolCalls: false, ...(answerLength ? { answerLength } : {}) },
        chatInstructions: "Be kind.",
    } as unknown as BotData);

function open(of: BotData, brick = true) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const onChange = vi.fn();
    new SayGroup({ target, props: { bot: of, open: true, onToggle: () => {}, onChange, brick } });
    const choice = (id: string) => target.querySelector(`[data-testid=bot-answer-${id}]`) as HTMLButtonElement;
    const picked = () => ["match", "short", "full"].filter((id) => choice(id).getAttribute("aria-checked") === "true");
    return { target, onChange, choice, picked };
}

describe("how much a Brick says, on the Personality group", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("asks by the Brick's name and offers the three choices", async () => {
        const page = open(bot("match"));
        await tick();
        expect(page.target.textContent).toContain("How much should Scout say?");
        expect(page.target.textContent).toContain("You can also tell Scout in chat, at any time.");
        expect(page.choice("match").textContent).toContain("New Bricks start here");
        expect(page.picked()).toEqual(["match"]);
        expect(page.target.querySelector("[data-testid=bot-answer-example]")?.textContent).toContain(
            'Example with "Match me"'
        );
    });

    it("does not offer to take it in chat for a room's bot, which has no such thing", async () => {
        const page = open(bot("match"), false);
        await tick();
        expect(page.target.textContent).toContain("How much should Scout say?");
        expect(page.target.textContent).not.toContain("in chat");
    });

    it.each([undefined, "any" as const])(
        'shows "Match me" on a Brick that never had the setting, or had any length (%s)',
        async (saved) => {
            const page = open(bot(saved));
            await tick();
            expect(page.picked()).toEqual(["match"]);
            expect(page.target.querySelector("[data-testid=bot-answer-example]")?.textContent).toContain(
                'Example with "Match me"'
            );
            page.choice("match").click();
            expect(page.onChange).not.toHaveBeenCalled();
        }
    );

    it("saves the choice tapped, keeping the rest, and nothing when it is tapped again", async () => {
        const page = open(bot("short"));
        await tick();
        page.choice("short").click();
        expect(page.onChange).not.toHaveBeenCalled();
        page.choice("full").click();
        expect(page.onChange).toHaveBeenCalledWith(
            expect.objectContaining({ behaviorConfig: { showToolCalls: false, answerLength: "full" } }),
            false
        );
    });
});
