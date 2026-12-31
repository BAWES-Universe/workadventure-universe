import { resolveCredentialUrl } from "../external-modules/admin-api/iframeAuth";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { PENDING_ANSWER_TIMEOUT_MS } from "../Stores/WokaMenuStore";
import { parsePage, type Change, type Page } from "./model";

/** Use the Orbit selected by this room. Only the Orbit session goes there, never the game's headers. */
export function pageReader(adminUrl: string) {
    const origin = resolveCredentialUrl(adminUrl, window.location.href).origin;
    return async function read(id: string, change?: Change): Promise<Page | null> {
        const controller = new AbortController();
        const abort = () => controller.abort();
        const release = botApiService.onIdentityChange(abort);
        // Same deadline as the other actions on this card, including time spent waiting for sign-in.
        const timer = setTimeout(abort, PENDING_ANSWER_TIMEOUT_MS);
        try {
            const { Authorization } = await botApiService.getEmotionsHeaders();
            if (!Authorization || controller.signal.aborted) throw new Error("No current session");
            const url = new URL("/api/brick-page", origin);
            if (!change) url.searchParams.set("id", id);
            const response = await fetch(url, {
                method: change ? "POST" : "GET",
                headers: { Authorization, "Content-Type": "application/json" },
                body: change ? JSON.stringify({ id, ...change }) : undefined,
                signal: controller.signal,
                cache: "no-store",
                credentials: "omit",
                redirect: "error",
            });
            if (!response.ok) throw new Error("Page unavailable");
            const result: unknown = await response.json();
            if (controller.signal.aborted) throw new Error("Page expired");
            return parsePage(result, id);
        } finally {
            clearTimeout(timer);
            release();
        }
    };
}
export type ReadPage = ReturnType<typeof pageReader>;
