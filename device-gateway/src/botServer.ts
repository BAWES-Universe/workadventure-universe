// The bot server's two doors for a spoken turn. The turn's one-time ticket from Orbit is all that opens them: the gateway
// holds no token of the bot server's.

import { readLimited } from "./limited.ts";

export interface BotView {
    rev: number;
    state: "hearing" | "heard" | "thinking" | "working" | "done" | "failed";
    reason?: string;
    resetsAt?: string;
    answer?: {
        caption?: unknown;
        more?: unknown;
        made?: unknown;
        needsOk?: unknown;
        ask?: { title?: unknown; place?: unknown } | null;
        tap?: unknown;
    };
    sound?: { bytes: number; sha256: string };
    /** The question the turn asked was answered somewhere else. */
    over?: unknown;
}

export type Looked =
    | { kind: "ok"; view: BotView }
    /** The bot server does not know the ticket: it was restarted, or the turn was let go. */
    | { kind: "gone" }
    | { kind: "down" };

const MAX_VIEW_BYTES = 16 * 1024;
/** An answer's sound: far above a few sentences of MP3, and the most the bot server makes of one. */
export const MAX_SOUND_BYTES = 4 * 1024 * 1024;

export class BotServer {
    constructor(private readonly url: string, private readonly timeoutMs = 30_000) {}

    private call(path: string, ticket: string, init: RequestInit = {}): Promise<Response> {
        return fetch(`${this.url}/api/devices/turns${path}`, {
            ...init,
            headers: { ...init.headers, Authorization: `Bearer ${ticket}` },
            redirect: "error",
            signal: AbortSignal.timeout(this.timeoutMs),
        });
    }

    /** The HTTP status of handing over the sound, 0 when there was no answer. 202 is taken. */
    async submit(ticket: string, sound: Buffer, heldMs?: number): Promise<number> {
        try {
            const response = await this.call(
                heldMs === undefined ? "" : `?held=${Math.max(0, Math.round(heldMs))}`,
                ticket,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/octet-stream" },
                    body: sound,
                }
            );
            await readLimited(response, MAX_VIEW_BYTES);
            return response.status;
        } catch {
            return 0;
        }
    }

    /** The turn once it is newer than `after`, or as it is after the bot server's own wait. */
    async look(ticket: string, after: number): Promise<Looked> {
        try {
            const response = await this.call(`?after=${after}`, ticket);
            const body = await readLimited(response, MAX_VIEW_BYTES);
            if (response.status === 404) return { kind: "gone" };
            if (!response.ok || body === null) return { kind: "down" };
            const view = JSON.parse(body.toString("utf8")) as BotView;
            return view && typeof view.rev === "number" && typeof view.state === "string"
                ? { kind: "ok", view }
                : { kind: "down" };
        } catch {
            return { kind: "down" };
        }
    }

    /** The answer's sound, when it is exactly what the turn said it would be. */
    async sound(ticket: string, bytes: number): Promise<Buffer | null> {
        try {
            if (!Number.isInteger(bytes) || bytes < 1 || bytes > MAX_SOUND_BYTES) return null;
            const response = await this.call("/sound", ticket);
            // Read no further than the length the turn named, whatever is sent
            const sound = await readLimited(response, bytes);
            return response.ok && sound?.byteLength === bytes ? sound : null;
        } catch {
            return null;
        }
    }

    /** `stop`: the board wants nothing more of this turn. `done`: it has shown and played the answer. */
    async tell(ticket: string, what: "stop" | "done", whole = false): Promise<void> {
        try {
            const response = await this.call(`/${what}${whole ? "?whole=1" : ""}`, ticket, { method: "POST" });
            await readLimited(response, MAX_VIEW_BYTES);
        } catch {
            // The bot server lets go of the turn by itself in time
        }
    }

    /** Their button under a question. False when the bot server did not take it. */
    async say(ticket: string, say: "yes" | "no" | "later"): Promise<boolean> {
        try {
            const response = await this.call(`/say?say=${say}`, ticket, { method: "POST" });
            await readLimited(response, MAX_VIEW_BYTES);
            return response.ok;
        } catch {
            return false;
        }
    }
}
