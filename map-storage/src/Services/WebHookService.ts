import axios from "axios";
import { asError } from "catch-unknown";
import * as Sentry from "@sentry/node";
import { WEB_HOOK_API_TOKEN } from "../Enum/EnvironmentVariable";

/**
 * Calls a webhook each time a WAM map is created, updated or deleted.
 */
export class WebHookService {
    private readonly pending = new Set<Promise<void>>();

    public constructor(private webHookUrl: string | undefined) {}

    public async drain(): Promise<void> {
        // Also the ones started while the first were awaited.
        while (this.pending.size) {
            // eslint-disable-next-line no-await-in-loop
            await Promise.allSettled([...this.pending]);
        }
    }

    /**
     * The webhook is called with a JSON body containing the following properties:
     * - domain: the domain of the map(s)
     * - mapPath: the path of the map (can be undefined if several files have been modified at once, like when a ZIP is uploaded)
     * - action: "update" or "delete"
     */
    public callWebHook(domain: string, mapPath: string | undefined, action: "update" | "delete"): void {
        if (!this.webHookUrl) {
            return;
        }

        const headers: Record<string, string> = {};
        if (WEB_HOOK_API_TOKEN) {
            headers["Authorization"] = WEB_HOOK_API_TOKEN;
        }

        // Saves stay non-blocking. Only shutdown waits for outstanding requests.
        const request = axios
            .post(
                this.webHookUrl,
                {
                    domain: domain,
                    mapPath: mapPath,
                    action: action,
                },
                {
                    maxContentLength: 1000000,
                    headers: {
                        "Content-Type": "application/json",
                        ...headers,
                    },
                    timeout: 10000,
                }
            )
            .then((r) => {
                console.debug(`[${new Date().toISOString()}] Webhook called successfully: ${r.status} ${r.statusText}`);
            })
            .catch((e: unknown) => {
                console.error(`[${new Date().toISOString()}] Error while calling webhook:`, e);
                Sentry.captureException(
                    // The message only: the whole error holds the request, with its Authorization header.
                    `Error while calling webhook: ${asError(e).message}. Domain: ${domain}, mapPath: ${
                        mapPath ?? "no map path"
                    }, action: ${action}`
                );
            })
            .finally(() => this.pending.delete(request));
        this.pending.add(request);
    }
}
