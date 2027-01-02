import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const orbit = vi.hoisted(() => ({
    getBotVoice: vi.fn(),
    saveBotVoice: vi.fn(),
    opened: vi.fn(),
}));

vi.mock("../../services/BotApiService", () => ({
    botApiService: {
        isInitialized: () => true,
        getBotVoice: orbit.getBotVoice,
        saveBotVoice: orbit.saveBotVoice,
        getBotAiOptions: () => Promise.resolve({ maker: { name: "Sara" }, viewerIsMaker: true }),
        getBotVoices: () => Promise.resolve([]),
        getBotVoiceSpeaking: () => Promise.resolve(null),
    },
}));
vi.mock("../../../admin-api/index", () => ({ canOpenOrbit: () => true, openOrbitPage: orbit.opened }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { BotData } from "../../types";
import { readBotVoice } from "../../voiceModel";
import VoiceGroup from "./VoiceGroup.svelte";

const speakingKey = {
    id: "key-el",
    adapter: "elevenlabs",
    name: "My ElevenLabs",
    recognition: false,
    speech: true,
    last4: "a1b2",
    models: [{ id: "tts", kind: "speech" }],
    health: { status: "working", downSince: null, downReason: null },
    month: { voiceReplies: 0, botVoiceReplies: 0 },
    limits: {},
};

/** A Brick that talks, speaking on Universe AI or on its owner's key. */
function talking(speaker: "uai" | "key-el", aloud?: "all") {
    const profile = {
        recognition: { providerId: "ears", model: "stt" },
        speech: { providerId: speaker === "uai" ? "mouth" : "key-el", model: "tts", voiceId: "v1", voiceName: "Katie" },
        ...(aloud ? { aloud } : {}),
    };
    return readBotVoice({
        enabled: true,
        universeAllows: true,
        revision: 1,
        revisions: [{ number: 1, profile, publishedById: "u1", publishedAt: "2026-11-03T07:00:00Z" }],
        lentKeys: speaker === "uai" ? [] : [speakingKey],
        serverProviderIds: ["ears", "mouth"],
        universeAi: {
            recognition: { providerId: "ears", adapter: "soniox", model: "stt", models: [] },
            speech: { providerId: "mouth", adapter: "cartesia", model: "tts", models: [] },
        },
        voiceLimits: {
            limits: { turnSeconds: 30, replyCharacters: 600, replySeconds: 60, listenMinutesPerDay: 60 },
            window: { hours: 5, signedIn: { voiceReplies: 25 } },
        },
    });
}

async function open(voice: ReturnType<typeof talking>) {
    orbit.getBotVoice.mockResolvedValue(voice);
    orbit.saveBotVoice.mockResolvedValue(voice);
    const target = document.createElement("div");
    document.body.appendChild(target);
    const view = new VoiceGroup({
        target,
        props: { bot: { id: "b1", name: "Scout" } as unknown as BotData, open: true, onToggle: () => {}, brick: true },
    });
    // Orbit's answer is in, and the page drawn with it
    await vi.waitFor(() => expect(target.querySelector("[data-testid='bot-voice-aloud-start']")).not.toBeNull());
    await tick();
    const get = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid='${id}']`);
    return {
        target,
        view,
        start: get("bot-voice-aloud-start"),
        all: get("bot-voice-aloud-all"),
        addKey: get("bot-voice-aloud-add-key"),
    };
}

describe("long answers aloud on the Voice group", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    it("on Universe AI: the start is picked, All of it can't be, and Add key opens the voice keys", async () => {
        const t = await open(talking("uai"));
        expect(t.target.textContent).toContain("Long answers aloud");
        expect(t.start?.getAttribute("aria-checked")).toBe("true");
        expect(t.all?.disabled).toBe(true);
        expect(t.all?.textContent).toContain("Needs your own voice key. Universe AI doesn't pay for this.");
        t.addKey?.click();
        expect(orbit.opened).toHaveBeenCalledWith("/admin/you/ai-keys");
        t.view.$destroy();
    });

    it("shows the start as picked when All of it was saved and speaking is no longer on a key", async () => {
        const t = await open(talking("uai", "all"));
        expect(t.start?.getAttribute("aria-checked")).toBe("true");
        expect(t.all?.getAttribute("aria-checked")).toBe("false");
        t.view.$destroy();
    });

    it('speaking on their own key: All of it can be picked, is saved as "all", and there is no Add key', async () => {
        const t = await open(talking("key-el"));
        expect(t.addKey).toBeNull();
        expect(t.all?.disabled).toBe(false);
        t.all?.click();
        await tick();
        expect(orbit.saveBotVoice).toHaveBeenCalledWith("b1", expect.objectContaining({ aloud: "all" }));
        t.view.$destroy();
    });

    it("saves nothing for the start: going back to it leaves the setting out", async () => {
        const t = await open(talking("key-el", "all"));
        expect(t.all?.getAttribute("aria-checked")).toBe("true");
        t.start?.click();
        await tick();
        expect(orbit.saveBotVoice.mock.calls[0][1]).not.toHaveProperty("aloud");
        t.view.$destroy();
    });
});
