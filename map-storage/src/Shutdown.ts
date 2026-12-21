import { mapsManager } from "./MapsManager";

export function registerShutdown(drainServers: () => Promise<void>): void {
    let stopping = false;
    const stop = () => {
        if (stopping) return;
        stopping = true;
        // Compose allows 90s. Report a failure before a forced kill if the store remains unavailable.
        setTimeout(() => {
            console.error("Map storage shutdown timed out. Map edits may still be unsaved.");
            process.exit(1);
        }, 85_000);

        // Save immediately even if a client stalls. Then include edits that finished while draining.
        Promise.all([drainServers(), mapsManager.flushLoadedMaps()])
            .then(() => mapsManager.flushLoadedMaps())
            .then(() => mapsManager.mapListService.drain())
            .then(() => process.exit(0))
            .catch((error) => {
                console.error("Map storage shutdown failed", error);
                process.exit(1);
            });
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
}
