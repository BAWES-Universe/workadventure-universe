import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const { updatePushSettings, overview } = vi.hoisted(() => {
    const settings = {
        directMessages: true,
        friendRequests: true,
        memberships: true,
        friendInRoom: false,
        friendLive: false,
        dmFrom: "friends_members",
        previews: true,
        quietHours: null as unknown,
    };
    let kept = settings as Record<string, unknown>;
    return {
        overview: { publicKey: "k", settings, devices: [] },
        // Answers as Orbit does: off keeps the times for next time
        updatePushSettings: vi.fn(async (change: Record<string, unknown>) => {
            const before = kept.quietHours;
            kept = { ...kept, ...change };
            if ("quietHours" in change) {
                if (change.quietHours) delete kept.savedQuietHours;
                else if (before) kept.savedQuietHours = before;
            }
            return kept;
        }),
    };
});

vi.mock("../../../src/front/external-modules/bots/services/BotApiService", () => ({
    botApiService: { getPushOverview: async () => overview, updatePushSettings, removePushDevice: vi.fn() },
}));
vi.mock("../../../src/front/Connection/LocalUserStore", () => ({
    localUserStore: {
        isLogged: () => true,
        getIgnoreFollowRequests: () => false,
        setIgnoreFollowRequests: vi.fn(),
    },
}));
vi.mock("../../../src/front/Administration/AnalyticsClient", () => ({ analyticsClient: {} }));
vi.mock("../../../src/front/Install/InstallWiring", () => ({ installApp: { install: vi.fn() } }));
vi.mock("../../../src/front/Install/InstallPlatform", () => ({ currentInstallEnvironment: () => ({}) }));
vi.mock("../../../src/front/Notification/Push/NotificationCardState", () => ({ blockedSteps: () => [] }));
vi.mock("../../../src/front/Notification/Push/PushDevice", async () => {
    const { writable } = await import("svelte/store");
    return {
        BROWSER_NAMES: {},
        describeDevice: () => ({ os: "iphone", kind: "phone", browser: "safari" }),
        pushAvailability: () => "ready",
        refreshThisDevice: async () => {},
        thisDeviceIdStore: writable(undefined),
        thisDeviceStateStore: writable("off"),
        updateThisDeviceState: () => {},
    };
});
// Tests load Svelte's server build, where onMount does nothing: the screen reads its settings there
vi.mock("svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("svelte")>()),
    onMount: (run: () => void) => queueMicrotask(run),
}));
// The real English words
vi.mock("../../../src/i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const english = (await import("../../../src/i18n/en-US/notification")).default;
    const words = (value: unknown): unknown =>
        typeof value === "string"
            ? () => value
            : new Proxy(() => "", { get: (_target, key) => words((value as Record<string, unknown>)?.[String(key)]) });
    return { LL: readable(words({ notification: english })), locale: readable("en-US") };
});

import NotificationsSettings from "../../../src/front/Components/Menu/Settings/NotificationsSettings.svelte";

const settle = async () => {
    for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await tick();
    }
};
const byId = (id: string) => document.getElementById(id) as HTMLInputElement | null;
const day = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const lastSaved = () => updatePushSettings.mock.calls.at(-1)?.[0].quietHours;

describe("Quiet hours in Settings > Notifications", () => {
    let component: NotificationsSettings | undefined;
    afterEach(() => {
        component?.$destroy();
        document.body.innerHTML = "";
    });

    it("starts off, turns on with a usual night, takes any times and days, and brings them back", async () => {
        const target = document.body.appendChild(document.createElement("div"));
        component = new NotificationsSettings({
            target,
            props: { openChoice: undefined, onToggleChoice: () => {} },
        });
        await settle();
        expect(byId("notify-quiet-hours")!.checked).toBe(false);
        expect(byId("quiet-hours-from")).toBeNull();

        byId("notify-quiet-hours")!.click();
        await settle();
        expect(lastSaved()).toMatchObject({ start: "22:00", end: "07:00" });
        expect(lastSaved()).not.toHaveProperty("days");

        const from = byId("quiet-hours-from")!;
        from.value = "23:30";
        from.dispatchEvent(new Event("change"));
        await settle();
        expect(lastSaved()).toMatchObject({ start: "23:30", end: "07:00" });

        // From and To cannot be the same: put back, nothing saved
        const saves = updatePushSettings.mock.calls.length;
        from.value = "07:00";
        from.dispatchEvent(new Event("change"));
        await settle();
        expect(from.value).toBe("23:30");
        expect(updatePushSettings.mock.calls.length).toBe(saves);

        day("Friday").click();
        await settle();
        day("Saturday").click();
        await settle();
        expect(lastSaved().days).toEqual([0, 1, 2, 3, 4]);
        expect(day("Friday").getAttribute("aria-pressed")).toBe("false");
        if (process.env.DUMP_HTML) {
            const { writeFileSync } = await import("node:fs");
            writeFileSync(process.env.DUMP_HTML, target.innerHTML);
        }

        byId("notify-quiet-hours")!.click();
        await settle();
        expect(lastSaved()).toBeNull();
        expect(byId("quiet-hours-from")).toBeNull();

        byId("notify-quiet-hours")!.click();
        await settle();
        expect(lastSaved()).toMatchObject({ start: "23:30", end: "07:00", days: [0, 1, 2, 3, 4] });
    });
});
