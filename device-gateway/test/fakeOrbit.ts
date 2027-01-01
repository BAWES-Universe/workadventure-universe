// Orbit's device routes as the gateway sees them: the same answers and statuses, with no signatures checked.
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface Call {
    route: string;
    body: Record<string, unknown>;
    authorization: string | undefined;
}

export interface Fault {
    status?: number;
    error?: string;
    /** Never answers. */
    hang?: boolean;
    /** Does what was asked and answers as usual, this much later. */
    delayMs?: number;
    /** Answers without end. */
    flood?: boolean;
    /** Does what was asked, then answers with the status. */
    after?: boolean;
    /** How many calls it lasts; for ever when absent. */
    times?: number;
}

export class FakeOrbit {
    readonly calls: Call[] = [];
    readonly faults = new Map<string, Fault>();
    /** Endless answers the caller has not yet hung up on. */
    flooding = 0;
    pairing: "show_code" | "confirm" | "linked" | "ended" = "show_code";
    approval = "approval-1";
    owner = "Amal";
    name = "Pocket Brick";
    seats = [{ seat: "seat-1", name: "Pip", look: "brick-orange" as string | null }];
    linkEnded = false;
    linkNumber = 1;
    /** The apps this device has, as Orbit lists them, each with its text; and the number of the list. */
    apps: (Record<string, unknown> & { id: string; revision: number; source: string })[] = [];
    appsRev = 0;
    /** What `turn` says instead of a ticket, and whether a turn may still be told to the board. */
    turnReason?: string;
    longestSeconds = 60;
    live = true;
    tickets = 0;
    private tokens = new Map<string, number>();
    private challenges = 0;
    private readonly server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => this.onRequest(req, res, Buffer.concat(chunks).toString()));
    });

    async listen(): Promise<string> {
        await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    }

    async close(): Promise<void> {
        this.server.closeAllConnections();
        await new Promise((resolve) => this.server.close(resolve));
    }

    of(route: string): Call[] {
        return this.calls.filter((call) => call.route === route);
    }

    private token(): { token: string; expiresAt: string; linkNumber: number } {
        const token = `bdt_secret-token-${this.tokens.size + 1}`;
        this.tokens.set(token, this.linkNumber);
        return {
            token,
            expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
            linkNumber: this.linkNumber,
        };
    }

    private onRequest(req: http.IncomingMessage, res: http.ServerResponse, text: string): void {
        const route = (req.url ?? "").replace("/api/devices/gateway/", "");
        const body = JSON.parse(text) as Record<string, unknown>;
        this.calls.push({ route, body, authorization: req.headers.authorization });
        const reply = (status: number, data: unknown) => {
            res.writeHead(status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(data));
        };
        const fault = this.faults.get(route);
        if (fault) {
            if (fault.times !== undefined && --fault.times <= 0) this.faults.delete(route);
            if (fault.hang) return;
            if (fault.flood) return this.flood(res);
            if (fault.delayMs !== undefined) {
                const [status, data] = this.act(route, body);
                setTimeout(() => reply(status, data), fault.delayMs);
                return;
            }
            if (fault.after) this.act(route, body);
            return reply(fault.status ?? 500, {
                error: fault.error ?? (fault.status === 401 ? "Refused" : "trouble"),
            });
        }
        const [status, data] = this.act(route, body);
        reply(status, data);
    }

    private flood(res: http.ServerResponse): void {
        this.flooding++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write('{"challenge":"');
        const more = setInterval(() => res.write("a".repeat(16 * 1024)), 1);
        res.on("close", () => {
            clearInterval(more);
            this.flooding--;
        });
    }

    private act(route: string, body: Record<string, unknown>): [number, unknown] {
        const refused: [number, unknown] = [401, { error: "Refused" }];
        switch (route) {
            case "challenge":
                return [
                    200,
                    {
                        challenge: `challenge-${++this.challenges}`,
                        expiresAt: new Date(Date.now() + 120_000).toISOString(),
                    },
                ];
            case "start":
                this.pairing = "show_code";
                return [
                    200,
                    {
                        deviceCode: "secret-device-code",
                        secret: "secret-link",
                        code: "123456",
                        link: "https://play.example.test/#device=secret-link",
                        expiresAt: new Date(Date.now() + 600_000).toISOString(),
                        interval: 1,
                    },
                ];
            case "state":
                return [
                    200,
                    this.pairing === "confirm"
                        ? {
                              state: "confirm",
                              owner: this.owner,
                              bricks: this.seats.map(({ name, look }) => ({ name, look })),
                              approval: this.approval,
                          }
                        : { state: this.pairing },
                ];
            case "confirm":
                if (this.pairing !== "confirm") return refused;
                if (body.answer === "link" && body.approval !== this.approval) return refused;
                if (body.answer === "refuse") {
                    this.pairing = "ended";
                    return [200, { linked: false }];
                }
                this.pairing = "linked";
                this.linkEnded = false;
                return [200, { linked: true, ...this.token(), name: this.name, seats: this.seats }];
            case "signin":
                return this.linkEnded ? refused : [200, { ...this.token(), name: this.name, seats: this.seats }];
            case "device":
                return this.linkEnded || this.tokens.get(String(body.token)) !== this.linkNumber
                    ? refused
                    : [
                          200,
                          {
                              name: this.name,
                              linkNumber: this.linkNumber,
                              seats: this.seats,
                              appsRev: this.appsRev,
                          },
                      ];
            case "turn":
                if (this.linkEnded || this.tokens.get(String(body.token)) !== this.linkNumber) return refused;
                return this.turnReason
                    ? [200, { reason: this.turnReason, longestSeconds: this.longestSeconds }]
                    : [200, { ticket: `bdu_ticket-${++this.tickets}`, longestSeconds: this.longestSeconds }];
            case "turn-live":
                return this.linkEnded ? refused : [200, { live: this.live }];
            case "apps":
                if (this.tokens.get(String(body.token)) !== this.linkNumber) return refused;
                return [200, { rev: this.appsRev, apps: this.apps.map(({ source: _, ...app }) => app) }];
            case "app": {
                const app = this.apps.find((one) => one.id === body.id && one.revision === body.revision);
                return app ? [200, { source: app.source, sha256: app.sha256 }] : [404, { error: "Not found" }];
            }
            case "app-ended":
            case "app-back":
                return [200, {}];
            case "apps-wiped":
                if (body.signature === "stale") return [409, { error: "Conflict" }];
                return body.signature === "signature" ? [200, {}] : refused;
            default:
                return [404, { error: "no route" }];
        }
    }
}
