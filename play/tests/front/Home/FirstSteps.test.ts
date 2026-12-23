import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hideFirstSteps, linkWasSent } from "../../../src/front/Home/FirstSteps";
import { glanceStore, refreshGlance } from "../../../src/front/Home/Glance";

const api = vi.hoisted(() => ({ hideGuidance: vi.fn(), getMyGlance: vi.fn() }));
vi.mock("../../../src/front/external-modules/bots/services/BotApiService", () => ({ botApiService: api }));

const glance = {
    worlds: 1,
    apps: { connected: 0, signedOut: 0 },
    aiKeys: { saved: 0, stopped: 0 },
    shareRoom: "friends" as const,
    firstSteps: { room: false, invite: false, star: false },
};
const steps = () => get(glanceStore)?.firstSteps;

beforeEach(() => {
    vi.clearAllMocks();
    api.hideGuidance.mockResolvedValue(undefined);
    glanceStore.set(glance);
});

describe("the first steps", () => {
    it("go away at once, and come back when that could not be kept", async () => {
        await hideFirstSteps();
        expect(steps()).toBeNull();
        expect(api.hideGuidance).toHaveBeenCalledWith("getStarted");

        glanceStore.set(glance);
        api.hideGuidance.mockRejectedValueOnce(new Error("no"));
        await expect(hideFirstSteps()).rejects.toThrow("no");
        expect(steps()).toEqual(glance.firstSteps);
    });

    it("count a link they sent as the invitation, once", () => {
        linkWasSent();
        linkWasSent();
        expect(steps()?.invite).toBe(true);
        expect(api.hideGuidance.mock.calls).toEqual([["firstInvite"]]);
    });

    it("stay away for someone who put them away, whatever they send", () => {
        glanceStore.set({ ...glance, firstSteps: null });
        linkWasSent();
        expect(steps()).toBeNull();
        expect(api.hideGuidance).not.toHaveBeenCalled();
    });

    it("are not shown where Orbit doesn't say, and the rest of You still is", async () => {
        api.getMyGlance.mockResolvedValue({ ...glance, worlds: 2, firstSteps: undefined });
        await refreshGlance();
        expect(get(glanceStore)).toEqual({ ...glance, worlds: 2, firstSteps: null });
    });
});
