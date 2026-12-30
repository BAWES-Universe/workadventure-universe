import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { publicAppAddress } from "../Brick";
import type { ConnectResult } from "./ConnectApp";
import { newPopupName } from "./Reconnect";

export type AppCheck =
    | { catalogKey: string }
    | { connectionId: string }
    | { name: string; address: string; source?: string; authType?: "oauth" | "none" | "bearer" | "api-key" };

/** Only Orbit receives the fragment. No contact with the App until the person chooses Check there. */
export function reviewUrl(origin: string, input: AppCheck): URL | undefined {
    const url = new URL("/apps/check", origin);
    const fields = new URLSearchParams({ gameOrigin: window.location.origin });
    if ("catalogKey" in input) fields.set("catalogKey", input.catalogKey);
    else if ("connectionId" in input) fields.set("connectionId", input.connectionId);
    else {
        const address = publicAppAddress(input.address);
        const source = publicAppAddress(input.source);
        if (!address || (input.source !== undefined && !source)) return;
        fields.set("address", address);
        fields.set("name", input.name);
        if (source) fields.set("source", source);
        if (input.authType) fields.set("authType", input.authType);
    }
    url.hash = fields.toString();
    return url;
}

export async function checkApp(input: AppCheck, signal?: AbortSignal): Promise<ConnectResult> {
    const origin = botApiService.adminOrigin;
    if (!origin || signal?.aborted) return { status: "blocked" };
    const url = reviewUrl(origin, input);
    if (!url) return { status: "blocked" };
    const popup = window.open(url.href, newPopupName(), "width=600,height=740");
    if (!popup) return { status: "blocked" };
    const appId = await new Promise<string | undefined>((resolve) => {
        const finish = (id?: string) => {
            clearInterval(timer);
            signal?.removeEventListener("abort", stop);
            window.removeEventListener("message", onMessage);
            popup.close();
            resolve(id);
        };
        const stop = () => finish();
        const onMessage = (event: MessageEvent) => {
            if (event.origin !== origin || event.source !== popup || event.data?.type !== "app-connected") return;
            const id: unknown = event.data.connectionId;
            if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return;
            if ("connectionId" in input && input.connectionId !== id) return;
            finish(id);
        };
        const timer = setInterval(() => {
            if (popup.closed) stop();
        }, 500);
        signal?.addEventListener("abort", stop);
        window.addEventListener("message", onMessage);
    });
    if (!appId || signal?.aborted || botApiService.adminOrigin !== origin) return { status: "stopped" };
    // A message alone never grants access. Confirm against the current person's Orbit session.
    try {
        const row = (await botApiService.getMyApp(appId)) as
            | { app?: { id?: unknown; connected?: unknown } }
            | undefined;
        if (
            row?.app?.id !== appId ||
            row.app.connected !== true ||
            signal?.aborted ||
            botApiService.adminOrigin !== origin
        ) {
            return { status: "unchecked" };
        }
        return { status: "connected", appId };
    } catch {
        return { status: "unchecked" };
    }
}
