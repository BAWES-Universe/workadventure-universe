import * as Sentry from "@sentry/node";
import { mapsManager } from "./MapsManager";

// Docker kills after 10 seconds unless told otherwise, so save first and keep every wait short.
const FIRST_SAVE_LIMIT_MS = 4_000;
export const DRAIN_LIMIT_MS = 3_000;
const REPORT_AFTER_MS = 8_000;
// Leaves time, inside the hard limit below, to repair the map list while a save is still being retried.
const REPAIR_LIST_AFTER_MS = 60_000;

function atMost(work: Promise<unknown>, milliseconds: number): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([
        work,
        new Promise<void>((resolve) => {
            timer = setTimeout(resolve, milliseconds);
        }),
    ]).finally(() => clearTimeout(timer));
}

export function registerShutdown(drainServers: () => Promise<void>): void {
    let stopping = false;
    const stop = () => {
        if (stopping) return;
        stopping = true;
        let saved = false;
        setTimeout(() => {
            if (saved) return;
            const message = "Map storage is still saving at shutdown. Map edits may be lost.";
            console.error(message, mapsManager.getLoadedMaps());
            Sentry.captureMessage(message, { level: "error", extra: { keys: mapsManager.getLoadedMaps() } });
            void Sentry.flush(1_000);
        }, REPORT_AFTER_MS).unref();
        // With a longer stop grace the retries go on. Never hang for ever.
        setTimeout(() => {
            console.error("Map storage shutdown timed out. Map edits may still be unsaved.");
            process.exit(1);
        }, 85_000);

        // Save every map at once, before closing anything: whoever takes over then reads the saved files.
        const firstSave = mapsManager.flushLoadedMaps();
        const allSaved = atMost(firstSave, FIRST_SAVE_LIMIT_MS)
            .then(() => atMost(drainServers(), DRAIN_LIMIT_MS))
            .then(() => firstSave)
            // Include edits that arrived while saving and draining. A later one is refused.
            .then(() => {
                mapsManager.closeEdits();
                return mapsManager.flushLoadedMaps();
            })
            .then(() => {
                saved = true;
            });
        // A room whose store stays away is retried to the end, and must not cost the others their map list repair.
        atMost(allSaved, REPAIR_LIST_AFTER_MS)
            .then(() => mapsManager.mapListService.drain())
            // The store can be back by the time the saves are through: the next repair decides.
            .catch((error) => {
                console.error("Could not repair the map list while saving", error);
                Sentry.captureException(error);
            })
            .then(() => allSaved)
            // A save confirmed since then starts its own update of the list.
            .then(() => mapsManager.mapListService.drain())
            .then(() => process.exit(0))
            .catch((error) => {
                console.error("Map storage shutdown failed", error);
                Sentry.captureException(error);
                void Sentry.flush(1_000).finally(() => process.exit(1));
            });
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
}
