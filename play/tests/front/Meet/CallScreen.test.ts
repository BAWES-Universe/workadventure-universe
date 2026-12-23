import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";

// Every text is "": the test reads the buttons by their test ids.
vi.mock("../../../src/i18n/i18n-svelte", () => {
    const deep = (): unknown => new Proxy(() => "", { get: () => deep() });
    return { default: readable(deep()) };
});

import CallScreen from "../../../src/front/Meet/CallScreen.svelte";
import type { MeetRoom } from "../../../src/front/Meet/MeetRoom";

const meet = {
    tiles: readable([]),
    reactions: readable([]),
    microphone: readable(false),
    camera: readable(false),
    blocked: readable(undefined),
    audioBlocked: readable(false),
    elsewhere: readable(false),
} as unknown as MeetRoom;

const SARA = { id: "g1", name: "Sara" };
const LINA = { id: "g2", name: "Lina" };

function tap(id: string): void {
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click();
}

describe("CallScreen: the door", () => {
    const onAdmit = vi.fn();
    const onDecline = vi.fn();
    const onDeclineAll = vi.fn();
    let component: CallScreen;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        component = new CallScreen({
            target: document.body,
            props: {
                meet,
                subtitle: "",
                hangUpLabel: "",
                onHangUp: vi.fn(),
                waiting: [SARA, LINA],
                onAdmit,
                onDecline,
                onDeclineAll,
            },
        });
    });
    afterEach(() => {
        component.$destroy();
        document.body.innerHTML = "";
        vi.useRealTimers();
    });

    it("does not let a double tap on Let in answer the next person too", async () => {
        await vi.advanceTimersByTimeAsync(700);
        tap("meetLetIn");
        // The card goes at once and the next one takes its place
        component.$set({ waiting: [LINA] });
        await tick();
        tap("meetLetIn");
        tap("meetNotNow");
        expect(onAdmit.mock.calls).toEqual([["g1"]]);
        expect(onDecline).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(700);
        tap("meetLetIn");
        expect(onAdmit).toHaveBeenLastCalledWith("g2");
    });

    it("stays answerable while the same card is only refreshed", async () => {
        await vi.advanceTimersByTimeAsync(700);
        component.$set({ waiting: [{ ...SARA }, { ...LINA }] });
        await tick();
        tap("meetNotNowAll");
        tap("meetNotNow");
        expect(onDeclineAll).toHaveBeenCalledTimes(1);
        expect(onDecline).toHaveBeenCalledWith("g1");
    });

    it("offers Not now to everyone only when more than one is waiting", async () => {
        component.$set({ waiting: [SARA] });
        await tick();
        expect(document.querySelector('[data-testid="meetNotNowAll"]')).toBeNull();
    });
});
