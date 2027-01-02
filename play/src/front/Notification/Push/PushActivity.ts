import { derived, get, type Readable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { navChat } from "../../Chat/Stores/ChatStore";
import { selectedRoomStore } from "../../Chat/Stores/SelectRoomStore";
import { chatVisibilityStore } from "../../Stores/ChatStore";
import { quietHoursStore } from "../QuietHours";
import type { PushActivityReport } from "./PushChat";

/**
 * The open-and-seen rule's half in the game (#863): each tab tells Orbit while Universe is in front there and which
 * chat is open, so a direct message someone is looking at, or will see in Universe, sends no notification. Orbit
 * counts a report as fresh for 45 seconds.
 */

/** How often the quiet hours are read again: a Brick or another device may have changed them. */
export const READ_QUIET_HOURS_EVERY_MS = 5 * 60_000;

/** For the sound and notifications this tab makes itself. Kept as last read when Orbit can't be reached. */
async function readQuietHours(): Promise<void> {
    try {
        const overview = await botApiService.getPushOverview();
        if (overview) quietHoursStore.set(overview.settings.quietHours);
    } catch {
        // Read again next time
    }
}

/** While in front, a report this often keeps it fresh in Orbit. */
export const REPORT_EVERY_MS = 30_000;
/** No key, tap or pointer for this long: they have walked away, so it no longer counts as in front. */
export const IDLE_AFTER_MS = 5 * 60_000;
/** A report Orbit did not take goes again after 10 seconds, then twice as long each time, up to this. */
export const RETRY_AT_MOST_EVERY_MS = 5 * 60_000;

/** How long after this many reports in a row did not reach Orbit the next one goes anyway. */
export function retryAfter(failures: number): number {
    return Math.min((REPORT_EVERY_MS / 3) * 2 ** Math.max(0, failures - 1), RETRY_AT_MOST_EVERY_MS);
}

export interface FrontSignals {
    visible: boolean;
    focused: boolean;
    lastInputAt: number;
    /** The chat open and shown in this tab, if any */
    openChatRoomId: string | null;
}

/** What this tab reports now. */
export function readReport(tabId: string, signals: FrontSignals, now: number): PushActivityReport {
    const front = signals.visible && signals.focused && now - signals.lastInputAt < IDLE_AFTER_MS;
    return { tabId, front, chatRoomId: front ? signals.openChatRoomId : null };
}

/** Whether a new report must go now: it says something different, or Orbit's copy of being in front is ageing. */
export function mustSend(
    previous: PushActivityReport | null,
    next: PushActivityReport,
    lastSentAt: number,
    now: number
): boolean {
    if (!previous) return next.front;
    if (previous.front !== next.front || previous.chatRoomId !== next.chatRoomId) return true;
    return next.front && now - lastSentAt >= REPORT_EVERY_MS;
}

function newTabId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The chat shown in this tab: the chat panel is open, on a chat, and that chat is selected. */
const openChatRoomIdStore: Readable<string | null> = derived(
    [selectedRoomStore, navChat, chatVisibilityStore],
    ([room, nav, visible]) => (visible && nav.key === "chat" && room ? room.id : null)
);

let stopActivity: (() => void) | undefined;

/**
 * Starts reporting from this tab, once per page, for a signed-in player whose Orbit is reachable. Returns the stop,
 * which also tells Orbit this tab is no longer in front.
 */
export function startPushActivity(): () => void {
    if (stopActivity) return stopActivity;
    if (typeof document === "undefined") return () => undefined;

    const tabId = newTabId();
    let lastInputAt = Date.now();
    let sent: PushActivityReport | null = null;
    let lastSentAt = 0;
    // Reports in a row that did not reach Orbit: one goes again once its wait is over, whatever changed
    let failures = 0;
    let retryAt = Number.POSITIVE_INFINITY;

    let frameInFocus: HTMLIFrameElement | null = null;

    const signals = (): FrontSignals => {
        // Keys and taps inside a call or a website opened in Universe stay in that frame, but moving the focus into
        // one is input: the idle time runs from then
        const frame = document.activeElement instanceof HTMLIFrameElement ? document.activeElement : null;
        if (frame && frame !== frameInFocus) lastInputAt = Date.now();
        frameInFocus = frame;
        return {
            visible: document.visibilityState === "visible",
            focused: document.hasFocus(),
            lastInputAt,
            openChatRoomId: get(openChatRoomIdStore),
        };
    };

    const send = (report: PushActivityReport, keepalive = false) => {
        sent = report;
        lastSentAt = Date.now();
        retryAt = Number.POSITIVE_INFINITY;
        botApiService
            .reportPushActivity(report, keepalive)
            .then((delivered) => {
                if (delivered) {
                    failures = 0;
                } else if (sent === report) {
                    failures++;
                    retryAt = Date.now() + retryAfter(failures);
                }
            })
            .catch(() => undefined);
    };

    const check = () => {
        const now = Date.now();
        const report = readReport(tabId, signals(), now);
        // Gone to the back: this is when the tab starts making its own notifications
        if (sent?.front && !report.front) void readQuietHours();
        // Going to the back may be the page closing (it is hidden before pagehide): that report must get out too
        if (now >= retryAt || mustSend(sent, report, lastSentAt, now)) send(report, !report.front);
    };

    const onInput = () => {
        const wasIdle = Date.now() - lastInputAt >= IDLE_AFTER_MS;
        lastInputAt = Date.now();
        if (wasIdle) check();
    };

    // Leaving the page: the last report must get out while it closes
    const onPageHide = () => {
        if (sent?.front) send({ tabId, front: false, chatRoomId: null }, true);
    };

    const inputEvents = ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"] as const;
    const inputOptions = { capture: true, passive: true };
    for (const type of inputEvents) window.addEventListener(type, onInput, inputOptions);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("blur", check);
    window.addEventListener("pagehide", onPageHide);
    const unsubscribeChat = openChatRoomIdStore.subscribe(() => check());
    const timer = setInterval(check, REPORT_EVERY_MS / 3);
    void readQuietHours();
    const quietHoursTimer = setInterval(() => void readQuietHours(), READ_QUIET_HOURS_EVERY_MS);

    stopActivity = () => {
        for (const type of inputEvents) window.removeEventListener(type, onInput, inputOptions);
        document.removeEventListener("visibilitychange", check);
        window.removeEventListener("focus", check);
        window.removeEventListener("blur", check);
        window.removeEventListener("pagehide", onPageHide);
        unsubscribeChat();
        clearInterval(timer);
        clearInterval(quietHoursTimer);
        onPageHide();
        stopActivity = undefined;
    };
    return stopActivity;
}
