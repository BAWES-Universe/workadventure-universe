// A device as the gateway sees it, for tests: it says what it is told to and keeps what it hears.
import { WebSocket } from "ws";

export type Heard = Record<string, unknown> & { t: string };

/** As long as a sealed device's RSA key (PS256) is written. The stand-in for Orbit checks no signature. */
export const SEALED_KEY = `sealed-${"k".repeat(556)}`;

export class TestDevice {
    readonly heard: Heard[] = [];
    /** Every binary frame heard, and how large each was. */
    readonly sound: Buffer[] = [];
    closeCode?: number;
    private read = 0;
    private readonly ws: WebSocket;
    private waiters: (() => void)[] = [];
    readonly opened: Promise<void>;

    constructor(url: string, options: { autoPong?: boolean; headers?: Record<string, string> } = {}) {
        this.ws = new WebSocket(url, options);
        this.opened = new Promise((resolve, reject) => {
            this.ws.on("open", () => resolve());
            this.ws.on("error", reject);
        });
        this.ws.on("error", () => undefined);
        this.ws.on("message", (data, isBinary) => {
            if (isBinary) {
                this.sound.push(data as Buffer);
                return this.wake();
            }
            this.heard.push(JSON.parse(data.toString()) as Heard);
            this.wake();
        });
        this.ws.on("close", (code) => {
            this.closeCode = code;
            this.wake();
        });
    }

    private wake(): void {
        for (const waiter of this.waiters.splice(0)) waiter();
    }

    send(message: unknown): void {
        this.ws.send(typeof message === "string" || Buffer.isBuffer(message) ? message : JSON.stringify(message));
    }

    /** The next message not yet taken, which must be of this type. */
    async next(type: string, withinMs = 3000): Promise<Heard> {
        const until = Date.now() + withinMs;
        while (this.read >= this.heard.length) {
            if (this.closeCode !== undefined) throw new Error(`closed ${this.closeCode} while waiting for ${type}`);
            if (Date.now() > until) throw new Error(`no ${type}`);
            await this.change(50);
        }
        const message = this.heard[this.read++]!;
        if (message.t !== type) throw new Error(`expected ${type}, got ${JSON.stringify(message)}`);
        return message;
    }

    /** Nothing more arrives for a while. */
    async quiet(ms = 200): Promise<void> {
        await new Promise((resolve) => setTimeout(resolve, ms));
        if (this.read < this.heard.length) throw new Error(`unexpected ${JSON.stringify(this.heard[this.read])}`);
    }

    async closed(withinMs = 3000): Promise<number> {
        const until = Date.now() + withinMs;
        while (this.closeCode === undefined) {
            if (Date.now() > until) throw new Error("still open");
            await this.change(50);
        }
        return this.closeCode;
    }

    private change(ms: number): Promise<void> {
        return new Promise((resolve) => {
            const timer = setTimeout(resolve, ms);
            this.waiters.push(() => {
                clearTimeout(timer);
                resolve();
            });
        });
    }

    drop(): void {
        this.ws.terminate();
    }

    async hello(publicKey = "public-key-of-the-test-device"): Promise<string> {
        await this.opened;
        this.send({ t: "hello", v: 1, publicKey });
        return (await this.next("challenge")).challenge as string;
    }

    start(challenge: string, algorithm = "ES256"): void {
        this.send({
            t: "start",
            algorithm,
            model: "Brick with a round screen",
            firmwareVersion: "0.6.0",
            challenge,
            signature: "signature",
        });
    }

    answer(answer: "link" | "refuse" = "link", approval = "approval-1"): void {
        this.send({
            t: "answer",
            deviceCode: "secret-device-code",
            answer,
            approval,
            nextDigest: answer === "link" ? "a".repeat(64) : "",
            signature: "signature",
        });
    }

    /** A sealed device sends no next secret. */
    signIn(challenge: string, nextDigest = "b".repeat(64)): void {
        this.send({
            t: "signin",
            firmwareVersion: "0.6.0",
            challenge,
            secret: "secret-of-the-device",
            nextDigest,
            signature: "signature",
        });
    }

    bye(challenge: string): void {
        this.send({ t: "bye", challenge, link: "c".repeat(64), signature: "s".repeat(512) });
    }
}
