// The bot server's doors for a spoken turn as the gateway sees them. A test moves the turn on with `move`.
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface Submitted {
    ticket: string;
    sound: Buffer;
}

export class FakeBot {
    readonly submitted: Submitted[] = [];
    readonly told: string[] = [];
    /** How long ago each hand-over said the board began its turn. */
    readonly held: (string | null)[] = [];
    /** Statuses the next hand-overs get instead of 202. */
    readonly refusals: number[] = [];
    /** How long a hand over takes to arrive: nothing of its turn is known before. */
    submitDelayMs = 0;
    /** Hand overs that have started to arrive. */
    arriving = 0;
    answerSound = Buffer.alloc(0);
    private view: Record<string, unknown> = { rev: 1, state: "hearing" };
    private readonly tickets = new Set<string>();
    private readonly waiting = new Set<() => void>();
    private readonly server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => this.onRequest(req, res, Buffer.concat(chunks)));
    });

    async listen(): Promise<string> {
        await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    }

    async close(): Promise<void> {
        this.server.closeAllConnections();
        await new Promise((resolve) => this.server.close(resolve));
    }

    move(change: Record<string, unknown>): void {
        this.view = { ...this.view, ...change, rev: (this.view.rev as number) + 1 };
        for (const waiter of [...this.waiting]) waiter();
    }

    /** As after a restart: no ticket is known and the turn starts again. */
    forget(): void {
        this.tickets.clear();
        this.view = { rev: 1, state: "hearing" };
        for (const waiter of [...this.waiting]) waiter();
    }

    private onRequest(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer): void {
        const url = new URL(req.url ?? "", "http://bot");
        const ticket = (req.headers.authorization ?? "").replace("Bearer ", "");
        const path = url.pathname.replace("/api/devices/turns", "");
        const json = (status: number, data: unknown) => {
            res.writeHead(status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(data));
        };
        if (req.method === "POST" && path === "") {
            const status = this.refusals.shift();
            if (status) return json(status, { reason: "failed" });
            const take = () => {
                this.submitted.push({ ticket, sound: body });
                this.held.push(url.searchParams.get("held"));
                this.tickets.add(ticket);
                json(202, { ok: true });
            };
            this.arriving++;
            return void (this.submitDelayMs ? setTimeout(take, this.submitDelayMs) : take());
        }
        if (!this.tickets.has(ticket)) return json(404, { reason: "unknown" });
        if (path === "/stop" || path === "/done" || path === "/say") {
            this.told.push(`${path.slice(1)}${url.search}`);
            return json(200, { ok: true });
        }
        if (path === "/sound") {
            res.writeHead(200, { "Content-Type": "audio/mpeg" });
            return void res.end(this.answerSound);
        }
        const answer = () => {
            clearTimeout(timer);
            this.waiting.delete(answer);
            if (res.writableEnded || res.destroyed) return;
            if (!this.tickets.has(ticket)) return json(404, { reason: "unknown" });
            json(200, this.view);
        };
        const timer = setTimeout(answer, 100);
        const state = this.view.state;
        // As the bot server: a turn that asked is still waited on after its answer
        const asked = !!(this.view.answer as { ask?: unknown } | undefined)?.ask && !this.view.over;
        const ended = (state === "done" && !asked) || state === "failed";
        if ((this.view.rev as number) > Number(url.searchParams.get("after")) || ended) return answer();
        this.waiting.add(answer);
    }
}
