import "phaser";
import "./front/style/index.scss";

import * as Sentry from "@sentry/svelte";
import App from "./front/Components/App.svelte";
import TitleBar from "./front/Components/TitleBar/TitleBar.svelte";
import { HtmlUtils } from "./front/WebRtc/HtmlUtils";
import { e2eHooks } from "./front/Utils/E2EHooks";
import { installViewportGuard, isTouchScreen } from "./front/Utils/ViewportGuard";
import { isIOS } from "./front/WebRtc/DeviceUtils";
import { installViewportResync } from "./front/Utils/ViewportResync";
import { analyticsClient } from "./front/Administration/AnalyticsClient";
import { startStoreFreezeWatchdog } from "./front/Utils/StoreFreezeWatchdog";
import { browserWatchdogStorage } from "./front/Connection/ReconnectWatchdog";
import { startInstallApp } from "./front/Install/InstallWiring";
import { startTitleBar } from "./front/TitleBar/WindowControlsOverlay";
import { captureEmailInvite } from "./front/Url/emailInvite";
import { captureDeviceLink } from "./front/Url/deviceLink";

// Initialize E2E hooks
declare global {
    interface Window {
        e2eHooks: typeof e2eHooks;
    }
}
window.e2eHooks = e2eHooks;

// Remove both kinds of link from the address before error reporting starts.
captureEmailInvite();
captureDeviceLink();

if (isTouchScreen(window)) {
    // Keeps the app pinned to the screen and unzoomed on iPhones and iPads (the keyboard, a pinch on the interface).
    // Only iOS pans or zooms the page this way (#486, #487), so desktop and Android keep their original layout.
    if (isIOS()) {
        document.documentElement.classList.add("touch-screen");
        installViewportGuard(undefined, {
            onZoomReset: (scale, reason) => analyticsClient.pageZoomReset({ scale, reason }),
            onShiftReset: (properties) => analyticsClient.pageShiftReset(properties),
        });
    }
    // A phone can report a wrong size to a page loaded or restored in the background, with no `resize` once it's
    // right: check again whenever the page is shown, and when the keyboard opens or closes.
    installViewportResync(undefined, {
        onResync: (properties) => analyticsClient.viewportResync(properties),
    });
}

// If the interface ever stops updating (see StoreFreezeWatchdog), refresh the page instead of leaving it dead.
startStoreFreezeWatchdog({
    isVisible: () => document.visibilityState === "visible",
    now: () => Date.now(),
    setInterval: (handler, ms) => setInterval(handler, ms),
    clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    lastReloadAt: browserWatchdogStorage.readLastReload,
    rememberReloadAt: browserWatchdogStorage.writeLastReload,
    reload: () => window.location.reload(),
    report: (properties) => {
        console.error("The interface stopped updating", properties);
        Sentry.captureMessage("Interface stopped updating (Svelte store queue stuck)", {
            level: "error",
            extra: properties,
        });
        analyticsClient.uiFrozen(properties);
    },
});

// The browser sends its install event once, early: listen before anything else loads.
startInstallApp();

// The installed computer app draws its own title bar when the browser hands it the strip (#1019). It is started before
// the game so the page is laid out below the strip from the first frame; the strip lives beside <body>, not in it.
if ("windowControlsOverlay" in navigator) {
    startTitleBar();
    const titleBarHost = document.createElement("div");
    document.documentElement.appendChild(titleBarHost);
    new TitleBar({ target: titleBarHost });
}

const app = new App({
    target: HtmlUtils.getElementByIdOrFail("app"),
});

export default app;
