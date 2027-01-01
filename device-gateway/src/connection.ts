// One device's connection. It passes the device's own proof to Orbit and tells the device what Orbit said.
//
//   hello ─▶ greeted ──start / again──▶ pairing ──press──▶ linked
//                └──────────────signin────────────────────▶ linked
//
// A linked device may also speak: a turn's messages and its sound go to `turns.ts`.
//
// A device forgets its link on `refused` and `unlinked`, so those are sent only for Orbit's own refusal. The token
// Orbit gives stays here, in memory, and ends with the connection.
import type { RawData, WebSocket } from "ws";
import { appLists, appText, cleanApps } from "./apps.ts";
import type { Counts } from "./log.ts";
import { cleanBricks, cleanName, cleanSeats, type DeviceMessage, frame, readDeviceMessage } from "./messages.ts";
import { type Orbit, type OrbitAnswer, RETRY_SECONDS, type Route } from "./orbit.ts";
import type { DevicePort, Turns } from "./turns.ts";

export interface Timings {
    /** For the first message. */
    firstMessageMs: number;
    /** For a device that is neither pairing nor linked to get there. */
    signInMs: number;
    /** Past a pairing's own life. */
    pairingGraceMs: number;
    /** How often a linked device's name and Bricks are asked for. */
    linkedPollMs: number;
    /** How long before a token ends the device is asked to sign in again. */
    renewBeforeMs: number;
    /** How long a sign-in that was asked for is waited for before it is asked again. */
    askAgainMs: number;
    /** How many seconds one of Orbit's seconds lasts here (tests shorten it). */
    secondMs: number;
}

export const DEFAULT_TIMINGS: Timings = {
    firstMessageMs: 15_000,
    signInMs: 2 * 60_000,
    pairingGraceMs: 30_000,
    linkedPollMs: 30_000,
    renewBeforeMs: 5 * 60_000,
    askAgainMs: 2 * 60_000,
    secondMs: 1000,
};

/** Stale challenges in a row before the device is told to wait. */
const STALE_TRIES = 3;
/** Messages waiting to be handled, and messages in a minute, before the connection is closed. */
const MAX_WAITING = 4;
const MAX_PER_MINUTE = 30;

export interface Host {
    readonly orbit: Orbit;
    readonly counts: Counts;
    readonly timings: Timings;
    readonly turns: Turns;
    /**
     * This connection now holds this device: an older one for the same key is closed. False when a newer one already
     * holds it; then this one is closed instead.
     */
    hold(publicKey: string, connection: Connection): boolean;
    release(publicKey: string, connection: Connection): void;
}

interface Pairing {
    deviceCode: string;
    interval: number;
    shownApproval?: string;
}

interface Linked {
    token: string;
    tokenEnds: number;
    /** What the device was last told, to send only changes. */
    shown: string;
    /** From when the device may be asked to sign in. */
    askFrom: number;
    /** The app engine the board said it runs. A board that never says is told nothing of apps. */
    engine?: number;
    /** The number of the app list the board was last sent. */
    appsRev?: number;
    /**
     * Listed apps the board has not asked for yet, and those it has (`id:revision`). Asking once for a listed app is not
     * one of the messages a minute holds: a board newly linked asks for all of them at once.
     */
    unasked: Set<string>;
    asked: Set<string>;
}

export class Connection {
    private publicKey?: string;
    private greeted = false;
    private pairing?: Pairing;
    private linked?: Linked;
    private closed = false;
    private stale = 0;
    private waiting = 0;
    private queue: Promise<void> = Promise.resolve();
    private windowStart = Date.now();
    private inWindow = 0;
    /** One thing sends binary frames at a time: a device could not tell an answer's sound from an app's text. */
    private binary: Promise<unknown> = Promise.resolve();
    private deadline?: NodeJS.Timeout;
    private poll?: NodeJS.Timeout;
    /** The next try for a challenge the device is owed and has not asked for. */
    private recovery?: NodeJS.Timeout;
    /** Called once, when the connection is linked or gone: it no longer counts against the unlinked limits. */
    onSettled?: () => void;

    /** This connection as a spoken turn sees it. */
    private readonly port: DevicePort;

    constructor(
        private readonly host: Host,
        private readonly ws: WebSocket,
        private readonly address: string | null,
        /** Later connections count higher. */
        readonly order: number
    ) {
        this.port = {
            address,
            publicKey: () => this.publicKey ?? "",
            open: () => !this.closed,
            send: (message) => this.send(message),
            sendSound: (chunk) => this.sendBinary(chunk),
            exclusive: (work) => this.exclusive(work),
            lookAgain: () => {
                const linked = this.linked;
                if (linked?.engine) this.run(() => this.pollLinked(linked));
            },
            token: () => this.linked?.token,
            tokenRefused: () => {
                const linked = this.linked;
                if (linked) this.run(() => this.askToSignIn(linked));
            },
        };
        this.arm(host.timings.firstMessageMs);
        ws.on("message", (data, isBinary) => this.receive(data, isBinary));
        ws.on("close", () => this.gone());
        ws.on("error", () => undefined);
    }

    /** Closed by the gateway. The device keeps what it holds and connects again. */
    close(code: number): void {
        if (this.closed) return;
        this.gone();
        this.ws.close(code);
    }

    private gone(): void {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(this.deadline);
        clearTimeout(this.poll);
        clearTimeout(this.recovery);
        if (this.publicKey) {
            this.host.turns.gone(this.port);
            this.host.release(this.publicKey, this);
        }
        this.linked = undefined;
        this.settle();
        this.host.counts.add("closed");
    }

    private settle(): void {
        this.onSettled?.();
        this.onSettled = undefined;
    }

    private arm(ms: number): void {
        clearTimeout(this.deadline);
        this.deadline = setTimeout(() => {
            this.host.counts.add("timed_out");
            this.close(1008);
        }, ms);
    }

    private send(message: Record<string, unknown>): void {
        if (!this.closed) this.ws.send(frame(message));
    }

    private sendBinary(chunk: Buffer): Promise<boolean> {
        return new Promise((resolve) => {
            if (this.closed) return resolve(false);
            this.ws.send(chunk, { binary: true }, (error) => resolve(!error && !this.closed));
        });
    }

    private exclusive<T>(work: () => Promise<T>): Promise<T> {
        const done = this.binary.then(work);
        this.binary = done.catch(() => undefined);
        return done;
    }

    private reject(): void {
        this.host.counts.add("rejected_message");
        this.close(1008);
    }

    private receive(data: RawData, isBinary: boolean): void {
        if (this.closed) return;
        // A turn's sound, in order, between `turn` and `turn_end`: not one of the messages a minute holds
        if (isBinary) {
            const chunk = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
            if (!this.linked || !this.host.turns.sound(this.port, chunk)) this.reject();
            return;
        }
        const now = Date.now();
        if (now - this.windowStart >= 60_000) [this.windowStart, this.inWindow] = [now, 0];
        const message = readDeviceMessage(data.toString());
        if (!message) return this.reject();
        const listed = message.t === "app_get" && this.askingForListed(`${message.id}:${message.revision}`);
        if (!listed && (++this.inWindow > MAX_PER_MINUTE || this.waiting >= MAX_WAITING)) return this.reject();
        if (!this.publicKey) {
            if (message.t !== "hello") return this.reject();
            this.publicKey = message.publicKey;
            this.arm(this.host.timings.signInMs);
        }
        // Heard at once, so nothing of a stopped turn goes out while this waits its turn
        if (message.t === "turn_stop" && this.linked) this.host.turns.halt(this.port, message.turn);
        if (!listed) this.waiting++;
        this.run(async () => {
            if (!listed) this.waiting--;
            await this.handle(message);
        });
    }

    /** True once for each app the board was listed. */
    private askingForListed(app: string): boolean {
        if (!this.linked?.unasked.delete(app)) return false;
        this.linked.asked.add(app);
        return true;
    }

    /** One thing at a time, so a poll never overtakes what the device asked. */
    private run(work: () => Promise<void>): void {
        this.queue = this.queue.then(async () => {
            if (this.closed) return;
            try {
                await work();
            } catch {
                // Also how work ends whose connection closed while Orbit was answering
                if (this.closed) return;
                this.host.counts.add("failed");
                this.close(1011);
            }
        });
    }

    /** Asks Orbit. An answer for a connection that has closed meanwhile is dropped: nothing more is done with it. */
    private async ask(route: Route, body: Record<string, unknown>): Promise<OrbitAnswer> {
        const answer = await this.host.orbit.call(route, body);
        if (this.closed) throw new Error("closed");
        return answer;
    }

    private async handle(message: DeviceMessage): Promise<void> {
        switch (message.t) {
            case "hello":
                // Said again only after `busy`, by the same device
                if (message.publicKey !== this.publicKey || this.greeted || this.pairing || this.linked)
                    return this.reject();
                await this.challenge();
                return;
            case "start":
                if (this.pairing || this.linked) return this.reject();
                return this.start(message);
            case "again":
                if (this.pairing || this.linked) return this.reject();
                return this.again(message.deviceCode);
            case "answer":
                return this.answer(message);
            case "signin":
                if (this.pairing) return this.reject();
                return this.signIn(message);
            case "turn":
                if (!this.linked) return this.reject();
                return this.host.turns.start(this.port, message);
            case "turn_end":
                if (!this.linked) return this.reject();
                return this.host.turns.finish(this.port, message.turn);
            case "turn_ask":
                if (!this.linked) return this.reject();
                return this.host.turns.ask(this.port, message.turn);
            case "turn_stop":
                if (!this.linked) return this.reject();
                return;
            case "turn_done":
                if (!this.linked) return this.reject();
                return this.host.turns.done(this.port, message.turn, message.whole === 1);
            case "turn_say":
                if (!this.linked) return this.reject();
                return this.host.turns.say(this.port, message.turn, message.say);
            case "apps_have":
                if (!this.linked) return this.reject();
                this.linked.engine = message.engine;
                return this.sendApps(this.linked, message.engine);
            case "app_get":
                if (!this.linked?.engine) return this.reject();
                return this.sendApp(this.linked, message.id, message.revision);
            case "app_ended":
                if (!this.linked?.engine) return this.reject();
                await this.ask("app-ended", {
                    token: this.linked.token,
                    id: message.id,
                    revision: message.revision,
                    reason: message.reason,
                    line: message.line,
                });
                return;
            case "app_back":
                if (!this.linked?.engine) return this.reject();
                await this.ask("app-back", { token: this.linked.token, id: message.id, revision: message.revision });
                return this.sendApps(this.linked);
            case "apps_wiped":
                if (this.pairing || this.linked) return this.reject();
                return this.wiped(message.challenge, message.signature);
        }
    }

    /** The list of apps as Orbit has it now. `engine`: only when the board has just said it. */
    private async sendApps(linked: Linked, engine?: number): Promise<void> {
        const answer = await this.ask("apps", { token: linked.token, ...(engine ? { engine } : {}) });
        if (answer.kind === "refused") return this.askToSignIn(linked);
        if (answer.kind !== "ok" || typeof answer.data.rev !== "number") return;
        const apps = cleanApps(answer.data.apps);
        // Its number is not kept, so the next look asks for it again
        if (!apps) return this.host.counts.add("apps_unreadable");
        linked.appsRev = answer.data.rev;
        const keys = apps.map((app) => `${String(app.id)}:${String(app.revision)}`);
        linked.unasked = new Set(keys.filter((key) => !linked.asked.has(key)));
        for (const part of appLists(answer.data.rev, apps)) this.send(part);
    }

    private async sendApp(linked: Linked, id: string, revision: number): Promise<void> {
        const answer = await this.ask("app", { token: linked.token, id, revision });
        if (answer.kind === "refused") return this.askToSignIn(linked);
        const text = answer.kind === "ok" ? appText(answer.data.source, answer.data.sha256) : null;
        // Changed or taken off since the board heard of it, or not to be had just now: it is sent the list again
        if (!text) return this.sendApps(linked);
        await this.exclusive(async () => {
            this.send({ t: "app", id, revision, bytes: text.bytes, sha256: text.sha256 });
            for (const chunk of text.frames) if (!(await this.sendBinary(chunk))) return;
            this.send({ t: "app_end", id });
        });
    }

    /**
     * Passed to Orbit with the board's own signature. `wiped` says Orbit recorded it, and nothing else does. Every answer
     * but `busy` brings a fresh challenge, as the board used its one: without `wiped` it tries again with that.
     */
    private async wiped(challenge: string, signature: string): Promise<void> {
        const answer = await this.ask("apps-wiped", {
            publicKey: this.publicKey,
            challenge,
            signature,
            address: this.address,
        });
        if (answer.kind === "busy") return this.busy(answer.retryIn);
        if (answer.kind === "ok") this.send({ t: "wiped" });
        await this.challenge();
    }

    /**
     * `quiet`: the gateway's own idea, so the device hears nothing of trouble. Returns the seconds to wait before
     * trying again when no challenge could be had.
     */
    private async challenge(quiet = false): Promise<number | undefined> {
        const answer = await this.ask("challenge", {
            publicKey: this.publicKey,
            address: this.address,
        });
        if (answer.kind === "ok" && typeof answer.data.challenge === "string") {
            this.greeted = true;
            clearTimeout(this.recovery);
            this.host.counts.add("challenged");
            this.send({ t: "challenge", challenge: answer.data.challenge });
            return undefined;
        }
        if (answer.kind === "refused") {
            this.refused();
            return undefined;
        }
        const retryIn = answer.kind === "busy" ? answer.retryIn : RETRY_SECONDS;
        if (!quiet) this.busy(retryIn);
        return retryIn;
    }

    /**
     * The device's link was seen only afterwards: it needs a challenge to sign in with and has nothing left to ask,
     * so one is tried for until it is sent. The sign-in deadline ends the tries.
     */
    private async recover(): Promise<void> {
        const retryIn = await this.challenge(true);
        if (retryIn === undefined) return;
        clearTimeout(this.recovery);
        this.recovery = setTimeout(
            () =>
                this.run(async () => {
                    if (!this.linked) await this.recover();
                }),
            retryIn * this.host.timings.secondMs
        );
    }

    private busy(retryIn = 15): void {
        this.host.counts.add("busy");
        this.send({ t: "busy", retryIn });
    }

    private refused(): void {
        const wasLinked = !!this.linked;
        this.host.counts.add(wasLinked ? "unlinked" : "refused");
        this.send({ t: wasLinked ? "unlinked" : "refused" });
        this.close(1000);
    }

    /** Everything Orbit can say to `start` and `signin` but yes. */
    private async turnedDown(answer: Exclude<OrbitAnswer, { kind: "ok" }>): Promise<void> {
        switch (answer.kind) {
            case "refused":
                return this.refused();
            case "stale":
                if (++this.stale > STALE_TRIES) {
                    this.stale = 0;
                    return this.busy();
                }
                await this.challenge();
                return;
            case "outdated":
                this.host.counts.add("outdated");
                this.stopBeingLinked();
                return this.send({ t: "update" });
            case "busy":
                return this.busy(answer.retryIn);
        }
    }

    private async start(message: Extract<DeviceMessage, { t: "start" }>): Promise<void> {
        const { algorithm, model, firmwareVersion, challenge, signature } = message;
        const answer = await this.ask("start", {
            publicKey: this.publicKey,
            algorithm,
            model,
            firmwareVersion,
            challenge,
            signature,
            address: this.address,
        });
        if (answer.kind !== "ok") return this.turnedDown(answer);
        const { deviceCode, code, link, expiresAt, interval } = answer.data;
        if (typeof deviceCode !== "string" || typeof code !== "string" || typeof link !== "string") return this.busy();
        this.stale = 0;
        const expiresIn = Math.max(1, Math.round((Date.parse(String(expiresAt)) - Date.now()) / 1000) || 600);
        this.host.counts.add("pairing_started");
        this.send({ t: "pairing", deviceCode, code, link, expiresIn });
        this.watch(
            {
                deviceCode,
                interval: Math.min(60, Math.max(1, Number(interval) || 5)),
            },
            expiresIn * this.host.timings.secondMs
        );
    }

    /** After a drop while pairing. */
    private async again(deviceCode: string): Promise<void> {
        const answer = await this.ask("state", { deviceCode });
        if (answer.kind !== "ok") return this.busy(answer.kind === "busy" ? answer.retryIn : undefined);
        const state = answer.data.state;
        if (state !== "show_code" && state !== "confirm" && state !== "linked" && state !== "ended") return this.busy();
        this.send({ t: "pairing_state", state });
        if (state === "linked") {
            await this.challenge();
            return;
        }
        if (state === "ended") return;
        const pairing: Pairing = { deviceCode, interval: 5 };
        this.watch(pairing, 600 * this.host.timings.secondMs);
        if (state === "confirm") this.showConfirm(pairing, answer.data);
    }

    private watch(pairing: Pairing, lifeMs: number): void {
        this.pairing = pairing;
        this.arm(lifeMs + this.host.timings.pairingGraceMs);
        this.pollPairingLater(pairing);
    }

    private pollPairingLater(pairing: Pairing): void {
        clearTimeout(this.poll);
        this.poll = setTimeout(
            () =>
                this.run(async () => {
                    if (this.pairing !== pairing) return;
                    await this.pollPairing(pairing);
                    if (this.pairing === pairing) this.pollPairingLater(pairing);
                }),
            pairing.interval * this.host.timings.secondMs
        );
    }

    private async pollPairing(pairing: Pairing): Promise<void> {
        const answer = await this.ask("state", {
            deviceCode: pairing.deviceCode,
        });
        if (answer.kind !== "ok") return;
        if (answer.data.state === "confirm") this.showConfirm(pairing, answer.data);
        // Linked by a press whose answer was lost: the device signs in with the secret it stored
        if (answer.data.state === "linked") {
            this.stopPairing();
            this.send({ t: "pairing_state", state: "linked" });
            await this.recover();
        }
        if (answer.data.state === "ended") this.ended();
    }

    private showConfirm(pairing: Pairing, data: Record<string, unknown>): void {
        const { owner, bricks, approval } = data;
        if (typeof approval !== "string" || approval === pairing.shownApproval) return;
        pairing.shownApproval = approval;
        this.send({
            t: "confirm",
            owner: cleanName(owner) || "your account",
            bricks: cleanBricks(bricks),
            approval,
        });
    }

    private stopPairing(): void {
        this.pairing = undefined;
        clearTimeout(this.poll);
        this.arm(this.host.timings.signInMs);
    }

    private ended(): void {
        this.stopPairing();
        this.send({ t: "ended" });
    }

    private async answer(message: Extract<DeviceMessage, { t: "answer" }>): Promise<void> {
        const { deviceCode, answer: pressed, approval, nextDigest, signature } = message;
        if (this.linked) return this.reject();
        // Sent again, or across the end of the pairing
        if (!this.pairing) return this.notTaken(deviceCode);
        if (deviceCode !== this.pairing.deviceCode) return this.reject();
        const answer = await this.ask("confirm", {
            deviceCode,
            answer: pressed,
            approval,
            nextDigest,
            signature,
        });
        if (answer.kind === "busy") return this.busy(answer.retryIn);
        if (answer.kind === "ok") {
            if (answer.data.linked === true) return this.enter(answer.data, "linked");
            return this.ended();
        }
        return this.notTaken(deviceCode);
    }

    /**
     * Orbit did not take the press. It may have taken it before and the answer was lost, or the owner picked again while
     * it was on its way: then the link being made is still open.
     */
    private async notTaken(deviceCode: string): Promise<void> {
        const answer = await this.ask("state", { deviceCode });
        if (answer.kind !== "ok") return this.busy();
        const { state } = answer.data;
        if (state === "show_code" || state === "confirm") return this.askAgain(deviceCode, answer.data);
        if (state !== "linked") return this.ended();
        this.stopPairing();
        this.send({ t: "pairing_state", state: "linked" });
        await this.challenge();
    }

    /** The press counted for nothing: the device is shown where the link stands now, and it is watched on. */
    private askAgain(deviceCode: string, data: Record<string, unknown>): void {
        let pairing = this.pairing;
        if (!pairing) {
            pairing = { deviceCode, interval: 5 };
            this.watch(pairing, 600 * this.host.timings.secondMs);
        }
        // Also the question it has already had: it is waiting on the press it made
        pairing.shownApproval = undefined;
        if (data.state === "confirm") return this.showConfirm(pairing, data);
        this.send({ t: "pairing_state", state: "show_code" });
    }

    private async signIn(message: Extract<DeviceMessage, { t: "signin" }>): Promise<void> {
        const { firmwareVersion, challenge, secret, nextDigest, signature } = message;
        const answer = await this.ask("signin", {
            publicKey: this.publicKey,
            firmwareVersion,
            challenge,
            secret,
            nextDigest,
            signature,
            address: this.address,
        });
        if (answer.kind !== "ok") return this.turnedDown(answer);
        await this.enter(answer.data, "signed_in");
    }

    private async enter(data: Record<string, unknown>, event: "linked" | "signed_in"): Promise<void> {
        const { token, expiresAt } = data;
        if (typeof token !== "string") return this.busy();
        const shown = { name: cleanName(data.name), seats: cleanSeats(data.seats) };
        this.stale = 0;
        this.pairing = undefined;
        // A renewed sign-in on the same connection: what the board said of its apps still holds
        const before = this.linked;
        this.linked = {
            engine: before?.engine,
            appsRev: before?.appsRev,
            unasked: before?.unasked ?? new Set(),
            asked: before?.asked ?? new Set(),
            token,
            tokenEnds: Date.parse(String(expiresAt)) || Date.now() + 60 * 60_000,
            shown: JSON.stringify(shown),
            askFrom: 0,
        };
        this.greeted = true;
        clearTimeout(this.deadline);
        this.settle();
        if (!this.host.hold(this.publicKey!, this)) return;
        this.host.counts.add(event);
        this.send({ t: "linked", ...shown });
        this.pollLinkedLater(this.linked);
    }

    private stopBeingLinked(): void {
        if (!this.linked) return;
        this.linked = undefined;
        clearTimeout(this.poll);
        this.arm(this.host.timings.signInMs);
    }

    private pollLinkedLater(linked: Linked): void {
        clearTimeout(this.poll);
        this.poll = setTimeout(
            () =>
                this.run(async () => {
                    if (this.linked !== linked) return;
                    await this.pollLinked(linked);
                    if (this.linked === linked) this.pollLinkedLater(linked);
                }),
            this.host.timings.linkedPollMs
        );
    }

    private async pollLinked(linked: Linked): Promise<void> {
        if (Date.now() > linked.tokenEnds - this.host.timings.renewBeforeMs) await this.askToSignIn(linked);
        const answer = await this.ask("device", {
            token: linked.token,
        });
        // A refused token is not the end of the link (a Brick taken off ends it too): only a refused sign-in is
        if (answer.kind === "refused") return this.askToSignIn(linked);
        if (answer.kind !== "ok") return;
        const shown = {
            name: cleanName(answer.data.name),
            seats: cleanSeats(answer.data.seats),
        };
        // A board that keeps apps is sent their list when it changed
        if (linked.engine && typeof answer.data.appsRev === "number" && answer.data.appsRev !== linked.appsRev)
            await this.sendApps(linked);
        const text = JSON.stringify(shown);
        if (text === linked.shown) return;
        linked.shown = text;
        this.host.counts.add("bricks_changed");
        this.send({ t: "bricks", ...shown });
    }

    private async askToSignIn(linked: Linked): Promise<void> {
        if (Date.now() < linked.askFrom) return;
        const retryIn = await this.challenge(true);
        // The long wait is for the device's answer: with nothing sent, only as long as Orbit asked for
        const wait = retryIn === undefined ? this.host.timings.askAgainMs : retryIn * this.host.timings.secondMs;
        linked.askFrom = Date.now() + wait;
    }
}
