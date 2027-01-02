import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { LOADING_JOINED, loadingProgressStore, reportJoinStep, startLoading } from "../../Stores/LoaderStore";
import { NavigationLoad } from "../NavigationLoad";

const posthog = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn() }));
vi.mock("posthog-js", () => ({ default: posthog }));
vi.mock("../../Enum/EnvironmentVariable", () => ({
    POSTHOG_API_KEY: "fixture",
    POSTHOG_URL: "https://posthog.test",
    RELEASE_VERSION: "v1.2.3",
}));

function clock(mainBytes: number | undefined, cssBytes: number) {
    document.head.innerHTML = `
        <script type="module" src="/assets/index-hash.js"></script>
        <link rel="modulepreload" href="/assets/shared-hash.js">
        <link rel="stylesheet" href="/assets/index-hash.css">`;
    let now = 100;
    const timing = {
        now: () => now++,
        mark: vi.fn(),
        measure: vi.fn(),
        getEntriesByType: (type: string) => (type === "navigation" ? [{ responseEnd: 12.1 }] : []),
        getEntriesByName: (name: string, type: string) => {
            const css = name.endsWith(".css");
            if (type !== "resource" || (!css && mainBytes === undefined)) return [];
            return [
                {
                    name,
                    responseEnd: css ? 44.3 : 73.9,
                    decodedBodySize: 800,
                    transferSize: css ? cssBytes : mainBytes,
                },
            ];
        },
    };
    vi.stubGlobal("performance", timing);
    return timing;
}

afterEach(() => {
    document.head.replaceChildren();
    vi.unstubAllGlobals();
});

describe("first playable room", () => {
    it("keeps only the successful attempt's stages, sends once, and strips SDK enrichment at the wire boundary", async () => {
        const timing = clock(510, 0);
        const { analyticsClient } = await import("../AnalyticsClient");
        const failed = analyticsClient.measureJoin(Promise.reject(new Error("aborted")), false);
        reportJoinStep("connection", failed);
        await Promise.resolve();
        expect(posthog.capture).not.toHaveBeenCalled();
        expect(timing.mark).not.toHaveBeenCalled();
        startLoading();
        const measure = analyticsClient.measureJoin(Promise.resolve(), true);
        for (const step of ["map", "scripts", "map", "chat", "woka", "connection"] as const)
            reportJoinStep(step, measure);
        expect(get(loadingProgressStore)).toBe(LOADING_JOINED);
        analyticsClient.measureJoin(Promise.resolve(), false);
        await vi.waitFor(() => expect(posthog.capture).toHaveBeenCalledTimes(1));
        analyticsClient.measureJoin(Promise.resolve(), true);
        await Promise.resolve();
        const values = {
            htmlMs: 12,
            mainMs: 74,
            mapMs: 101,
            scriptsMs: 102,
            chatMs: 103,
            avatarMs: 104,
            connectionMs: 105,
            readyMs: 106,
            transferBytes: 1020,
            account: "signed_in",
            release: "v1.2.3",
            cache: "mixed",
            device: "other",
        };
        expect(posthog.capture.mock.calls).toEqual([["wa_ready_to_play", values]]);
        expect(timing.mark).toHaveBeenCalledTimes(8);
        expect(timing.measure).toHaveBeenCalledTimes(8);
        for (const [stage, ms] of Object.entries(values)) {
            if (!stage.endsWith("Ms")) continue;
            const key = stage.slice(0, -2);
            expect(timing.mark).toHaveBeenCalledWith(`universe:${key}`, { startTime: expect.closeTo(Number(ms), 0) });
            expect(timing.measure).toHaveBeenCalledWith(`universe.load.${key}`, {
                start: 0,
                end: expect.closeTo(Number(ms), 0),
            });
        }

        const { before_send } = posthog.init.mock.calls[0][1];
        const uuid = "00000000-0000-7000-8000-000000000001";
        const timestamp = new Date(0);
        const dirty = {
            distinct_id: "person",
            $device_id: "phone",
            $session_id: "session",
            $current_url: "https://play.test/secret",
            roomId: "private",
            name: "Sara",
            text: "message",
            $ip: "192.0.2.1",
            extra: { url: "https://play.test/secret" },
        };
        const event = before_send({
            uuid,
            timestamp,
            event: "wa_ready_to_play",
            properties: { ...values, ...dirty },
            $set: dirty,
            $set_once: dirty,
            other: dirty,
        });
        expect(event).toEqual({
            event: "wa_ready_to_play",
            uuid,
            timestamp,
            properties: {
                ...values,
                token: "fixture",
                distinct_id: uuid,
                $geoip_disable: true,
                $process_person_profile: false,
            },
        });
        expect(before_send({ ...event, properties: { distinct_id: "guest@example.test" } })).toBeNull();
        expect(before_send({ ...event, uuid: "person" })).toBeNull();
        const injected = before_send({
            ...event,
            properties: {
                ...dirty,
                transferBytes: -1,
                account: "person",
                device: "phone",
                cache: "room",
                release: "192.0.2.1",
                chatMs: "message",
                connectionMs: Infinity,
                scriptsMs: NaN,
                avatarMs: { nested: "name" },
            },
        });
        expect(injected.properties).toEqual({
            release: "unknown",
            token: "fixture",
            distinct_id: uuid,
            $geoip_disable: true,
            $process_person_profile: false,
        });
    });

    it.each([
        [0, 0, "cache", 0],
        [100, 50, "network", 250],
        [undefined, 50, "unknown", undefined],
    ] as const)("counts the initial files only (%s, %s)", async (js, css, cache, transferBytes) => {
        clock(js, css);
        const load = new NavigationLoad();
        const send = vi.fn();
        load.join(Promise.resolve(), false, undefined, send);
        await Promise.resolve();
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ account: "guest", cache, transferBytes }));
    });

    it("never treats completed steps alone as success and tolerates restricted timing APIs", async () => {
        const timing = clock(200, 100);
        timing.mark.mockImplementation(() => {
            throw new Error("no user timing");
        });
        const load = new NavigationLoad();
        const send = vi.fn();
        const pending = load.join(new Promise<void>(() => {}), false, undefined, send);
        for (const step of ["connection", "scripts", "woka", "map", "chat"] as const) reportJoinStep(step, pending);
        await Promise.resolve();
        expect(send).not.toHaveBeenCalled();
        load.join(Promise.resolve(), false, undefined, send);
        await Promise.resolve();
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0][0]).not.toHaveProperty("connectionMs");
    });
});
