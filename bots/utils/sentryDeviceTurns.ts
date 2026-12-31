/**
 * A turn spoken on a linked device arrives as sound, with its one-time ticket in the headers. Neither may reach Sentry:
 * those requests are not traced, their bodies are not read for it, and an event that arose during one keeps no headers or
 * body of it.
 */
export const isDeviceTurnRequest = (url: string | undefined): boolean => !!url && url.includes("/api/devices/");

export function withoutDeviceTurnRequest<E extends { request?: { url?: string; headers?: unknown; data?: unknown; query_string?: unknown; cookies?: unknown } }>(event: E): E {
    const request = event.request;
    if (request && isDeviceTurnRequest(request.url)) {
        delete request.headers;
        delete request.data;
        delete request.query_string;
        delete request.cookies;
    }
    return event;
}
