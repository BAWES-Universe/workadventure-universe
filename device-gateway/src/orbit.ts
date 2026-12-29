// The only address the gateway calls: Orbit's device routes (docs/DEVICE-LINK.md in Orbit), with the gateway's own
// token. Every answer is turned into what it means for the device.

export interface Seat {
    seat: string;
    name: string;
    look: string | null;
}

export type OrbitAnswer = { /** Orbit said it knows session keys, as every answer of one that does. */ sessions?: true } & (
    | { kind: "ok"; data: Record<string, unknown> }
    /** The link is over, the key is unknown or the signature is wrong. The one answer that may make a device forget. */
    | { kind: "refused" }
    /** The challenge ran out or was used. */
    | { kind: "stale" }
    /** The firmware is older than Orbit accepts for this device. */
    | { kind: "outdated" }
    /** Anything else: limits, trouble, a wrong setting. Nothing is forgotten. */
    | { kind: "busy"; retryIn: number }
);

export type Route = "challenge" | "start" | "state" | "confirm" | "signin" | "device" | "request";

/** Seconds a device waits after trouble, and after too many tries (Orbit counts them in windows of ten minutes). */
export const RETRY_SECONDS = 15;
export const LIMITED_RETRY_SECONDS = 60;
const MAX_ANSWER_BYTES = 64 * 1024;

export class Orbit {
    constructor(private readonly url: string, private readonly token: string, private readonly timeoutMs = 10_000) {}

    async call(route: Route, body: Record<string, unknown>): Promise<OrbitAnswer> {
        try {
            const response = await fetch(`${this.url}/api/devices/gateway/${route}`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify(body),
                redirect: "error",
                signal: AbortSignal.timeout(this.timeoutMs),
            });
            const text = await readLimited(response);
            const data = text === null ? null : parseObject(text);
            const sessions = data?.sessions === true ? ({ sessions: true } as const) : {};
            if (response.ok) return data ? { kind: "ok", data, ...sessions } : { kind: "busy", retryIn: RETRY_SECONDS };
            // Orbit's own words as well as the status: a proxy or a login page answering 401 must not unlink anything
            if (response.status === 401 && data?.error === "Refused") return { kind: "refused", ...sessions };
            if (response.status === 409) return { kind: "stale" };
            if (response.status === 426) return { kind: "outdated" };
            return {
                kind: "busy",
                retryIn: response.status === 429 ? LIMITED_RETRY_SECONDS : RETRY_SECONDS,
            };
        } catch {
            return { kind: "busy", retryIn: RETRY_SECONDS };
        }
    }
}

/** The answer's text, or null once it passes the limit: the rest of it is not read. */
async function readLimited(response: Response): Promise<string | null> {
    const reader = response.body?.getReader();
    if (!reader) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks).toString("utf8");
        size += value.byteLength;
        if (size > MAX_ANSWER_BYTES) {
            await reader.cancel().catch(() => undefined);
            return null;
        }
        chunks.push(value);
    }
}

function parseObject(text: string): Record<string, unknown> | null {
    try {
        const value: unknown = JSON.parse(text);
        return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}
