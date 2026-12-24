// The bot server's two doors for a spoken turn. The turn's one-time ticket from Orbit is all that opens them: the gateway
// holds no token of the bot server's.

export interface BotView {
    rev: number;
    state: "hearing" | "heard" | "thinking" | "working" | "done" | "failed";
    reason?: string;
    resetsAt?: string;
    answer?: { caption?: unknown; more?: unknown; made?: unknown; needsOk?: unknown };
    sound?: { bytes: number; sha256: string };
}

export type Looked =
    | { kind: "ok"; view: BotView }
    /** The bot server does not know the ticket: it was restarted, or the turn was let go. */
    | { kind: "gone" }
    | { kind: "down" };

const MAX_VIEW_BYTES = 16 * 1024;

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
    async submit(ticket: string, sound: Buffer): Promise<number> {
        try {
            const response = await this.call("", ticket, {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream" },
                body: sound,
            });
            await response.arrayBuffer();
            return response.status;
        } catch {
            return 0;
        }
    }

    /** The turn once it is newer than `after`, or as it is after the bot server's own wait. */
    async look(ticket: string, after: number): Promise<Looked> {
        try {
            const response = await this.call(`?after=${after}`, ticket);
            const text = await response.text();
            if (response.status === 404) return { kind: "gone" };
            if (!response.ok || text.length > MAX_VIEW_BYTES) return { kind: "down" };
            const view = JSON.parse(text) as BotView;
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
            const response = await this.call("/sound", ticket);
            if (!response.ok) return null;
            const sound = Buffer.from(await response.arrayBuffer());
            return sound.byteLength === bytes ? sound : null;
        } catch {
            return null;
        }
    }

    /** `stop`: the board wants nothing more of this turn. `done`: it has shown and played the answer. */
    async tell(ticket: string, what: "stop" | "done"): Promise<void> {
        try {
            const response = await this.call(`/${what}`, ticket, { method: "POST" });
            await response.arrayBuffer();
        } catch {
            // The bot server lets go of the turn by itself in time
        }
    }
}
