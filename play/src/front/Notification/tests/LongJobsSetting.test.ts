import { afterEach, describe, expect, it, vi } from "vitest";
import { settle } from "../../Components/Woka/tests/i18nStub";
import NotificationsSettings from "../../Components/Menu/Settings/NotificationsSettings.svelte";

// Run onMount in Vitest, as on the other Settings screens.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../i18n/i18n-svelte", async () => ({
    ...(await import("../../Components/Woka/tests/i18nStub")).i18nStub,
    locale: (await import("svelte/store")).readable("en-US"),
}));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: { isLogged: () => true, getIgnoreFollowRequests: () => false },
}));
vi.mock("../../Administration/AnalyticsClient", () => ({ analyticsClient: {} }));
vi.mock("../../Install/InstallWiring", () => ({ installApp: {} }));
vi.mock("../../Install/InstallPlatform", () => ({ currentInstallEnvironment: () => ({}) }));
vi.mock("../Push/NotificationCardState", () => ({ blockedSteps: () => [] }));
vi.mock("../Push/PushDevice", async () => {
    const { readable } = await import("svelte/store");
    return {
        describeDevice: () => ({ os: "iphone" }),
        pushAvailability: () => "ready",
        refreshThisDevice: () => Promise.resolve(),
        thisDeviceIdStore: readable(undefined),
        thisDeviceStateStore: readable("on"),
        updateThisDeviceState: vi.fn(),
    };
});

const api = vi.hoisted(() => ({ getPushOverview: vi.fn(), updatePushSettings: vi.fn() }));
vi.mock("../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));

describe("Long jobs in Notifications", () => {
    const row = () => document.querySelector<HTMLInputElement>("#notify-long-jobs");
    let page: NotificationsSettings;
    async function mount(settings: object) {
        api.getPushOverview.mockResolvedValue({ settings, devices: [] });
        page = new NotificationsSettings({
            target: document.body,
            props: { openChoice: undefined, onToggleChoice: vi.fn() },
        });
        await settle();
    }

    afterEach(() => {
        page.$destroy();
        vi.clearAllMocks();
    });

    it("shows nothing extra on an older Orbit and checks again on the next visit", async () => {
        await mount({ friendLive: false });
        expect(row()).toBeNull();
        expect(document.querySelector("#notify-friend-live")).not.toBeNull();
        page.$destroy();
        await mount({ longJobs: false });
        expect(row()?.checked).toBe(false);
        expect(api.updatePushSettings).not.toHaveBeenCalled();
    });

    it("saves only longJobs and restores the confirmed setting if Orbit refuses a change", async () => {
        await mount({ longJobs: true, friendLive: true });
        expect(row()?.checked).toBe(true);
        expect(row()?.labels?.[0].textContent).toContain("notification.push.settings.longJobsHint");
        api.updatePushSettings.mockResolvedValueOnce({ longJobs: false, friendLive: true });
        row()?.click();
        await settle();
        expect(api.updatePushSettings).toHaveBeenCalledWith({ longJobs: false });
        expect(row()?.checked).toBe(false);

        api.updatePushSettings.mockResolvedValueOnce(undefined);
        row()?.click();
        await settle();
        expect(api.updatePushSettings).toHaveBeenLastCalledWith({ longJobs: true });
        expect(row()?.checked).toBe(false);
        expect(document.querySelector('[role="status"]')?.textContent).toContain("saveFailed");
    });
});
