import type { LoadingJoinStep } from "../Stores/LoaderStore";
import { isTouchScreen } from "../Utils/ViewportGuard";
import { LOAD_STAGES, type LoadProperties, type LoadStage } from "./AnalyticsPrivacy";

type Times = Partial<Record<LoadStage, number>>;
type Startup = Pick<LoadProperties, "cache" | "transferBytes"> & { times: Times };

/** Read this once, as the entry module runs, before click-driven imports can add more links. */
function startup(): Startup {
    const result: Startup = { times: {}, cache: "unknown" };
    try {
        const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
        if (navigation?.responseEnd > 0) result.times.html = navigation.responseEnd;

        const files = new Set<string>();
        for (const node of document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>(
            'script[type="module"][src], link[rel="modulepreload"][href], link[rel="stylesheet"][href]'
        )) {
            // Cross-origin zeros can mean that timing access was refused. Never report them as a cache hit.
            const url = "src" in node ? node.src : node.href;
            if (new URL(url).origin === location.origin) files.add(url);
        }
        if (!files.size) return result;
        let cached = 0;
        let bytes = 0;
        let end = 0;
        for (const file of files) {
            const [entry] = performance.getEntriesByName(file, "resource") as PerformanceResourceTiming[];
            if (!(entry?.responseEnd > 0) || !(entry.decodedBodySize > 0) || !(entry.transferSize >= 0)) return result;
            if (entry.transferSize === 0) cached++;
            bytes += entry.transferSize;
            end = Math.max(end, entry.responseEnd);
        }
        result.cache = cached === 0 ? "network" : cached === files.size ? "cache" : "mixed";
        result.transferBytes = bytes;
        result.times.main = end;
    } catch {
        // Missing entries or restricted performance APIs leave those fields unknown.
    }
    return result;
}

function elapsed(): number | undefined {
    try {
        return performance.now();
    } catch {
        return undefined;
    }
}

/** A navigation can have multiple scenes, even several overlapping join attempts. Only the first playable one wins. */
export class NavigationLoad {
    private readonly initial = startup();
    private sent = false;

    join(ready: Promise<void>, signedIn: boolean, release: string | undefined, send: (data: LoadProperties) => void) {
        if (this.sent) return;
        const times = { ...this.initial.times };
        // A join step finishing alone, a splash timeout or a scene disappearing is never a successful load.
        ready
            .then(() => {
                if (this.sent) return;
                this.sent = true;
                times.ready = elapsed();
                const data: LoadProperties = {
                    account: signedIn ? "signed_in" : "guest",
                    device: isTouchScreen(window) ? "touch" : "other",
                    release: release ?? "unknown",
                    cache: this.initial.cache,
                    transferBytes: this.initial.transferBytes,
                };
                for (const stage of LOAD_STAGES) {
                    const ms = times[stage];
                    if (ms === undefined) continue;
                    data[`${stage}Ms`] = ms;
                    try {
                        // BrowserTracing's addPerformanceEntries turns User Timing measures into spans on the
                        // existing pageload trace. Marks also let the local benchmark read the exact same clock.
                        performance.mark(`universe:${stage}`, { startTime: ms });
                        performance.measure(`universe.load.${stage}`, { start: 0, end: ms });
                    } catch {
                        // A browser without User Timing Level 3 can still send the numbers.
                    }
                }
                send(data);
            })
            .catch(() => undefined);
        return (step: LoadingJoinStep) => {
            // Chat records when the room stops waiting, including the existing timeout.
            const stage = step === "woka" ? "avatar" : step;
            times[stage] ??= elapsed();
        };
    }
}
