// The gateway's door: one WebSocket path for devices, and /health.
import http from "node:http";
import { type AddressInfo, isIPv6 } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { Connection, DEFAULT_TIMINGS, type Host, type Timings } from "./connection.ts";
import { Counts } from "./log.ts";
import { MAX_FRAME_BYTES } from "./messages.ts";
import { Orbit } from "./orbit.ts";

export interface GatewayOptions {
    port: number;
    host: string;
    orbitUrl: string;
    token: string;
    /** How many proxies of ours stand in front. 0: the address is the connection's own. */
    trustedProxies: number;
    /** Connections not yet linked, from one address and in all. */
    maxUnlinkedPerAddress?: number;
    maxUnlinked?: number;
    maxConnections?: number;
    timings?: Partial<Timings>;
    orbitTimeoutMs?: number;
    pingMs?: number;
    write?: (line: string) => void;
}

const PING_MS = 30_000;
const REPORT_MS = 60_000;

/** An IPv6 address as its /64, which is what one home or one server is given; an IPv4 address as it is. */
function network(address: string): string {
    const plain = address.replace(/%.*$/, "").replace(/^::ffff:(?=\d+\.)/i, "");
    if (!isIPv6(plain)) return plain;
    // A dotted ending stands for the last two groups
    const written = plain.replace(/\d+\.\d+\.\d+\.\d+$/, "0:0");
    const [head = "", tail] = written.split("::");
    const before = head ? head.split(":") : [];
    const after = tail ? tail.split(":") : [];
    const groups =
        tail === undefined
            ? before
            : [...before, ...Array<string>(8 - before.length - after.length).fill("0"), ...after];
    return `${groups
        .slice(0, 4)
        .map((group) => parseInt(group, 16).toString(16))
        .join(":")}::/64`;
}

/** What a device is counted under. Behind our proxies it is the address the outermost of them saw. */
export function addressOf(
    forwarded: string | string[] | undefined,
    own: string | undefined,
    trustedProxies: number
): string | null {
    const chain = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
    const given = trustedProxies > 0 ? chain[chain.length - trustedProxies] ?? own : own;
    return given ? network(given).slice(0, 64) : null;
}

export class DeviceGateway implements Host {
    readonly counts = new Counts();
    readonly orbit: Orbit;
    readonly timings: Timings;
    private readonly server = http.createServer((req, res) => this.onHttp(req, res));
    private readonly wss = new WebSocketServer({
        noServer: true,
        maxPayload: MAX_FRAME_BYTES,
    });
    private readonly connections = new Set<Connection>();
    private readonly held = new Map<string, Connection>();
    /** A connection waiting for the owner's OK while another of the same device is let in. */
    private readonly beside = new Map<string, Connection>();
    private readonly unlinked = new Map<string, number>();
    private unlinkedTotal = 0;
    private accepted = 0;
    private pingTimer?: NodeJS.Timeout;
    private reportTimer?: NodeJS.Timeout;

    constructor(private readonly options: GatewayOptions) {
        this.orbit = new Orbit(options.orbitUrl, options.token, options.orbitTimeoutMs);
        this.timings = { ...DEFAULT_TIMINGS, ...options.timings };
        this.server.on("upgrade", (req, socket, head) => this.onUpgrade(req, socket, head));
    }

    async listen(): Promise<number> {
        await new Promise<void>((resolve, reject) => {
            this.server.once("error", reject);
            this.server.listen(this.options.port, this.options.host, () => resolve());
        });
        const missed = new WeakMap<object, number>();
        // A ping every 30 seconds; a device that missed two in a row is gone
        this.pingTimer = setInterval(() => {
            for (const ws of this.wss.clients) {
                const count = missed.get(ws) ?? 0;
                if (count >= 2) {
                    ws.terminate();
                    continue;
                }
                if (count === 0) ws.once("pong", () => missed.set(ws, 0));
                missed.set(ws, count + 1);
                ws.ping();
            }
        }, this.options.pingMs ?? PING_MS);
        this.pingTimer.unref?.();
        this.reportTimer = setInterval(() => this.counts.report(this.options.write ?? console.log), REPORT_MS);
        this.reportTimer.unref?.();
        return (this.server.address() as AddressInfo).port;
    }

    async close(): Promise<void> {
        clearInterval(this.pingTimer);
        clearInterval(this.reportTimer);
        for (const connection of [...this.connections]) connection.close(1001);
        for (const ws of this.wss.clients) ws.terminate();
        this.wss.close();
        this.server.closeAllConnections();
        await new Promise((resolve) => this.server.close(resolve));
    }

    hold(publicKey: string, connection: Connection, open: boolean): boolean {
        const other = this.held.get(publicKey);
        if (!open && other && other !== connection && other.isOpen) {
            this.replace(this.beside.get(publicKey), connection);
            this.beside.set(publicKey, connection);
            return true;
        }
        if (other && other.order > connection.order) {
            this.replace(connection, other);
            return false;
        }
        this.takeOver(publicKey, connection);
        // One waiting device at most: the newest
        if (!open) this.replace(this.beside.get(publicKey), connection);
        return true;
    }

    takeOver(publicKey: string, connection: Connection): void {
        const other = this.held.get(publicKey);
        this.held.set(publicKey, connection);
        if (this.beside.get(publicKey) === connection) this.beside.delete(publicKey);
        this.replace(other, connection);
    }

    private replace(old: Connection | undefined, by: Connection): void {
        if (!old || old === by) return;
        this.counts.add("replaced");
        old.close(4000);
    }

    release(publicKey: string, connection: Connection): void {
        if (this.held.get(publicKey) === connection) this.held.delete(publicKey);
        if (this.beside.get(publicKey) === connection) this.beside.delete(publicKey);
    }

    private onHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
        if (req.method === "GET" && req.url === "/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        res.writeHead(404).end();
    }

    private onUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
        socket.on("error", () => undefined);
        const turnAway = (status: string) => {
            socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
            socket.destroy();
        };
        if (req.url !== "/v1") return turnAway("404 Not Found");
        const address = addressOf(
            req.headers["x-forwarded-for"],
            req.socket.remoteAddress,
            this.options.trustedProxies
        );
        const from = this.unlinked.get(address ?? "") ?? 0;
        if (
            from >= (this.options.maxUnlinkedPerAddress ?? 10) ||
            this.unlinkedTotal >= (this.options.maxUnlinked ?? 500) ||
            this.connections.size >= (this.options.maxConnections ?? 5000)
        ) {
            this.counts.add("over_limit");
            return turnAway("429 Too Many Requests");
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => {
            this.unlinked.set(address ?? "", from + 1);
            this.unlinkedTotal++;
            const connection = new Connection(this, ws, address, ++this.accepted);
            connection.onSettled = () => {
                const left = (this.unlinked.get(address ?? "") ?? 1) - 1;
                if (left > 0) this.unlinked.set(address ?? "", left);
                else this.unlinked.delete(address ?? "");
                this.unlinkedTotal--;
            };
            this.connections.add(connection);
            ws.on("close", () => this.connections.delete(connection));
            this.counts.add("connected");
        });
    }
}
