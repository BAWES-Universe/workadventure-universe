import type { Readable, Unsubscriber } from "svelte/store";
import { currentInstallEnvironment, isInstalledApp } from "./InstallPlatform";

let stop: Unsubscriber | undefined;
let pending: (() => Promise<void>) | undefined;
let writing = false;

// Apply the last count after an in-flight update, including a clear on sign-out or a change of room.
async function update(write: () => Promise<void>): Promise<void> {
    if (writing) {
        pending = write;
        return;
    }
    writing = true;
    try {
        await write();
    } catch {
        // A device may decline a badge. Never prompt for permissions or interrupt chat.
    } finally {
        flushPending();
    }
}

function flushPending(): void {
    writing = false;
    const next = pending;
    pending = undefined;
    if (next) void update(next);
}

export function stopAppBadge(): void {
    stop?.();
}

export function watchAppBadge(unread: () => Readable<number>): Unsubscriber | undefined {
    stopAppBadge();
    if (
        !isInstalledApp(currentInstallEnvironment()) ||
        typeof navigator.setAppBadge !== "function" ||
        typeof navigator.clearAppBadge !== "function"
    ) {
        return;
    }

    const unsubscribe = unread().subscribe((count) => {
        void update(() => (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()));
    });
    const cleanup = () => {
        if (stop !== cleanup) return;
        stop = undefined;
        unsubscribe();
        void update(() => navigator.clearAppBadge());
    };
    stop = cleanup;
    return cleanup;
}
