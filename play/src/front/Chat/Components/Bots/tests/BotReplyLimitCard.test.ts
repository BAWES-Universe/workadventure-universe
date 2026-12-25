import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
const openBrickMind = vi.fn();
vi.mock("../../../Bricks/Templates/OpenBrick", () => ({
    openBrickMind: (...args: unknown[]) => openBrickMind(...args),
}));
const openBotPage = vi.fn();
vi.mock("../../../../external-modules/bots/index", () => ({
    openBotPage: (...args: unknown[]) => openBotPage(...args),
}));
vi.mock("../../../Utils", () => ({ sendLogin: vi.fn() }));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { askBotMaker: vi.fn() },
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { BotReplyLimit } from "../../../Bots/BotReplyLimit";
import BotReplyLimitCard from "../BotReplyLimitCard.svelte";

const limit = (over: Partial<BotReplyLimit> = {}): BotReplyLimit => ({
    limit: "universe-ai",
    resetsAt: "2026-12-18T10:00:00.000Z",
    who: "maker",
    botId: "b-1",
    botName: "Nora",
    ...over,
});

describe("the reply-limit card's Use my AI key (28 Nov mobile bug)", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.clearAllMocks();
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    async function show(value: BotReplyLimit) {
        shown = new BotReplyLimitCard({ target, props: { replyLimit: value } });
        await tick();
    }
    const key = () => target.querySelector<HTMLButtonElement>('[data-testid="botReplyLimitKey"]');

    it("opens the Brick's page on its keys, not the room's Bot editor", async () => {
        await show(limit());
        expect(key()?.textContent?.trim()).toBe("Use my AI key");
        key()?.click();
        expect(openBrickMind).toHaveBeenCalledTimes(1);
        expect(openBrickMind).toHaveBeenCalledWith("b-1", "use-my-key");
        expect(openBotPage).not.toHaveBeenCalled();
    });

    it("is offered to the maker only", async () => {
        for (const who of ["member", "guest"] as const) {
            // eslint-disable-next-line no-await-in-loop
            await show(limit({ who }));
            expect(key()).toBeNull();
            shown?.$destroy();
            shown = undefined;
        }
    });
});
