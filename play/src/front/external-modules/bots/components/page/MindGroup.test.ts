import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
// The tests run Svelte's server build, where onMount does nothing; the group loads what Orbit offers when it is shown
const game = vi.hoisted(() => ({
    isInitialized: vi.fn(() => true),
    getMyAiKeys: vi.fn(() => Promise.resolve([] as Array<{ id: string; name: string }>)),
    getAvailableAIProviders: vi.fn(() => Promise.resolve([] as unknown[])),
    getBotAiOptions: vi.fn(() => Promise.resolve(null as unknown)),
}));
vi.mock("../../services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../admin-api/index", () => ({ canOpenOrbit: () => true, openOrbitPage: vi.fn() }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { BotData } from "../../types";
import { askBrickMind, takeBrickMindWish } from "../../brickMindWish";
import MindGroup from "./MindGroup.svelte";

// A Brick not on Universe AI yet, so the Universe AI question has something to ask when a wish asks for it
const bot = { id: "b1", name: "Brick", enabled: true } as unknown as BotData;
const options = {
    current: null,
    universeAi: { available: true },
    maker: { id: "u1", name: "Khalid" },
    viewerIsMaker: true,
    keys: [],
};

const settle = async () => {
    for (let i = 0; i < 4; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
};

describe("the Mind part opened by the reply-limit card's Use my AI key (28 Nov mobile bug)", () => {
    let target: HTMLElement;
    let view: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        target?.remove();
        // a wish nobody took is let go
        takeBrickMindWish("b1");
        vi.clearAllMocks();
    });

    async function show(open: boolean) {
        game.getBotAiOptions.mockResolvedValue(options);
        target = document.createElement("div");
        document.body.appendChild(target);
        const onToggle = vi.fn();
        view = new MindGroup({
            target,
            props: { bot, open, onToggle, onChange: vi.fn(), brick: true },
        });
        await settle();
        return onToggle;
    }

    it("opens the Mind part on a closed page, and takes the wish so it opens once", async () => {
        const onToggle = await show(false);
        askBrickMind("b1", "use-my-key");
        await settle();
        expect(onToggle).toHaveBeenCalledTimes(1);
        expect(onToggle).toHaveBeenCalledWith("mind");
        expect(takeBrickMindWish("b1")).toBeUndefined();
    });

    it("changes nothing: no model list, no Universe AI question, no save", async () => {
        const onChange = vi.fn();
        game.getBotAiOptions.mockResolvedValue(options);
        target = document.createElement("div");
        document.body.appendChild(target);
        view = new MindGroup({ target, props: { bot, open: true, onToggle: vi.fn(), onChange, brick: true } });
        await settle();
        askBrickMind("b1", "use-my-key");
        await settle();
        expect(target.querySelector('[data-testid="bot-universe-ai-ask"]')).toBeNull();
        expect(target.querySelector('[data-testid="bot-runs-on"]')).not.toBeNull();
        expect(onChange).not.toHaveBeenCalled();
    });

    it("leaves the Mind part open when it already is", async () => {
        const onToggle = await show(true);
        askBrickMind("b1", "use-my-key");
        await settle();
        expect(onToggle).not.toHaveBeenCalled();
    });
});
