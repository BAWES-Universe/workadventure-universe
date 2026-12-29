// One device's connection. It passes the device's own proof to Orbit and tells the device what Orbit said.
//
//   hello ─▶ greeted ──start / again──▶ pairing ──press──▶ linked
//                └──────────────signin────────────────────▶ linked
//
// A link that needs its owner's OK is in one more state while it has none: it is told nothing of its owner's, and may
// only ask for the OK. `linked` and `waiting` answer a sign-in or the press, and only they tell the device its next
// secret was taken. What a later poll finds is said as `open` and `locked`, which can cross a sign-in on its way.
//
// For a device that sends a session key, only an Orbit that says it knows session keys is believed. One from before this
// (deployed in the wrong order, or rolled back) would refuse what the device signs and it would forget its link, or
// would let it in without the OK. Such an answer counts as trouble: nothing is forgotten and nothing is opened.
//
// A device forgets its link on `refused` and `unlinked`, so those are sent only for Orbit's own refusal. The token
// Orbit gives stays here, in memory, and ends with the connection.
import type { RawData, WebSocket } from "ws";
import type { Counts } from "./log.ts";
import { cleanBricks, cleanName, cleanSeats, type DeviceMessage, frame, readDeviceMessage } from "./messages.ts";
import type { Orbit, OrbitAnswer, Route } from "./orbit.ts";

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
    /**
     * This connection now holds this device: an older one for the same key is closed. False when a newer one already
     * holds it; then this one is closed instead. A connection that waits for the owner's OK closes no open one: it
     * stands beside it until it is let in.
     */
    hold(publicKey: string, connection: Connection, open: boolean): boolean;
    /** The owner let this one in: it holds the device now, however old it is. */
    takeOver(publicKey: string, connection: Connection): void;
    release(publicKey: string, connection: Connection): void;
}

interface Pairing {
    deviceCode: string;
    interval: number;
    shownApproval?: string;
}

interface Session {
    token: string;
    tokenEnds: number;
    /** When the device was last asked to sign in again. */
    askedAt: number;
}

interface Linked extends Session {
    /** What the device was last told, to send only changes. */
    shown: string;
}

interface Waiting extends Session {
    /** A request for the OK is pending, and its digits are on the device's screen. */
    asking: boolean;
}

/** Seconds before such a device tries again while Orbit does not know session keys. */
const OLD_ORBIT_RETRY_SECONDS = 60;
/** How often a device that shows its digits is asked about, in Orbit's seconds. */
const ASKING_POLL_SECONDS = 5;

export class Connection {
    private publicKey?: string;
    private greeted = false;
    /** This device sent a session key on this connection. */
    private hasSessionKey = false;
    /** What the latest challenge said of Orbit. */
    private orbitKnowsSessions = false;
    private pairing?: Pairing;
    private linked?: Linked;
    /** Signed in without the owner's OK. Never together with `linked`: what reads `linked` sees only what is open. */
    private locked?: Waiting;
    private closed = false;
    private stale = 0;
    private waiting = 0;
    private queue: Promise<void> = Promise.resolve();
    private windowStart = Date.now();
    private inWindow = 0;
    private deadline?: NodeJS.Timeout;
    private timer?: NodeJS.Timeout;
    /** Called once, when the connection is linked or gone: it no longer counts against the unlinked limits. */
    onSettled?: () => void;

    constructor(
        private readonly host: Host,
        private readonly ws: WebSocket,
        private readonly address: string | null,
        /** Later connections count higher. */
        readonly order: number
    ) {
        this.arm(host.timings.firstMessageMs);
        ws.on("message", (data, isBinary) => this.receive(data, isBinary));
        ws.on("close", () => this.gone());
        ws.on("error", () => undefined);
    }

    /** Told what is its owner's. */
    get isOpen(): boolean {
        return !!this.linked;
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
        clearTimeout(this.timer);
        if (this.publicKey) this.host.release(this.publicKey, this);
        this.linked = undefined;
        this.locked = undefined;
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

    private reject(): void {
        this.host.counts.add("rejected_message");
        this.close(1008);
    }

    private receive(data: RawData, isBinary: boolean): void {
        if (this.closed) return;
        const now = Date.now();
        if (now - this.windowStart >= 60_000) [this.windowStart, this.inWindow] = [now, 0];
        const message = isBinary ? null : readDeviceMessage(data.toString());
        if (!message || ++this.inWindow > MAX_PER_MINUTE || this.waiting >= MAX_WAITING) return this.reject();
        if (!this.publicKey) {
            if (message.t !== "hello") return this.reject();
            this.publicKey = message.publicKey;
            this.arm(this.host.timings.signInMs);
        }
        this.waiting++;
        this.run(async () => {
            this.waiting--;
            await this.handle(message);
        });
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
        if (route === "challenge") this.orbitKnowsSessions = answer.sessions === true;
        const acts = answer.kind === "ok" || answer.kind === "refused";
        if (this.hasSessionKey && acts && !answer.sessions) return { kind: "busy", retryIn: OLD_ORBIT_RETRY_SECONDS };
        return answer;
    }

    /**
     * Asked before a session key goes to Orbit. When the latest challenge did not say Orbit knows them, asks for another,
     * since it may have been brought up to date while the device waited.
     */
    private async orbitTakesSessionKeys(): Promise<boolean> {
        if (!this.orbitKnowsSessions) {
            await this.ask("challenge", { publicKey: this.publicKey, address: this.address });
        }
        return this.orbitKnowsSessions;
    }

    private async handle(message: DeviceMessage): Promise<void> {
        const signedIn = !!(this.linked || this.locked);
        switch (message.t) {
            case "hello":
                // Said again only after `busy`, by the same device
                if (message.publicKey !== this.publicKey || this.greeted || this.pairing || signedIn)
                    return this.reject();
                return this.challenge();
            case "start":
                if (this.pairing || signedIn) return this.reject();
                return this.start(message);
            case "again":
                if (this.pairing || signedIn) return this.reject();
                return this.again(message.deviceCode);
            case "answer":
                return this.answer(message);
            case "signin":
                if (this.pairing) return this.reject();
                return this.signIn(message);
            case "ask":
                // May cross the `linked` that was on its way
                if (this.linked) return;
                if (!this.locked) return this.reject();
                return this.askForOk(this.locked);
        }
    }

    /** `quiet`: the gateway's own idea, so the device hears nothing of trouble and it is tried again later. */
    private async challenge(quiet = false): Promise<void> {
        const answer = await this.ask("challenge", {
            publicKey: this.publicKey,
            address: this.address,
        });
        if (answer.kind === "ok" && typeof answer.data.challenge === "string") {
            this.greeted = true;
            this.host.counts.add("challenged");
            return this.send({ t: "challenge", challenge: answer.data.challenge });
        }
        if (answer.kind === "refused") return this.refused();
        if (!quiet) this.busy(answer.kind === "busy" ? answer.retryIn : undefined);
    }

    private busy(retryIn = 15): void {
        this.host.counts.add("busy");
        this.send({ t: "busy", retryIn });
    }

    private refused(): void {
        const wasLinked = !!(this.linked || this.locked);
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
                return this.challenge();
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
        if (state === "linked") return this.challenge();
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
        clearTimeout(this.timer);
        this.timer = setTimeout(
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
            await this.challenge(true);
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
        clearTimeout(this.timer);
        this.arm(this.host.timings.signInMs);
    }

    private ended(): void {
        this.stopPairing();
        this.send({ t: "ended" });
    }

    private async answer(message: Extract<DeviceMessage, { t: "answer" }>): Promise<void> {
        const { deviceCode, answer: pressed, approval, nextDigest, signature, sessionKey, sessionSignature } = message;
        if (this.linked || this.locked) return this.reject();
        // Sent again, or across the end of the pairing
        if (!this.pairing) return this.notTaken(deviceCode);
        if (deviceCode !== this.pairing.deviceCode) return this.reject();
        if (sessionKey !== undefined) {
            if (!(await this.orbitTakesSessionKeys())) return this.busy(OLD_ORBIT_RETRY_SECONDS);
            this.hasSessionKey = true;
        }
        const answer = await this.ask("confirm", {
            deviceCode,
            answer: pressed,
            approval,
            nextDigest,
            signature,
            ...(sessionKey === undefined ? {} : { sessionKey, sessionSignature }),
        });
        if (answer.kind === "busy") return this.busy(answer.retryIn);
        // A board without a session key, on an account that needs one: nothing was taken
        if (answer.kind === "outdated") {
            this.stopPairing();
            return this.turnedDown(answer);
        }
        if (answer.kind === "ok") {
            if (answer.data.linked === true) return this.enter(answer.data, "linked");
            return this.ended();
        }
        return this.notTaken(deviceCode);
    }

    /** Orbit did not take the press. It may have taken it before, and the answer was lost. */
    private async notTaken(deviceCode: string): Promise<void> {
        const state = await this.ask("state", { deviceCode });
        if (state.kind !== "ok") return this.busy();
        if (state.data.state !== "linked") return this.ended();
        this.stopPairing();
        this.send({ t: "pairing_state", state: "linked" });
        await this.challenge();
    }

    private async signIn(message: Extract<DeviceMessage, { t: "signin" }>): Promise<void> {
        const { firmwareVersion, challenge, secret, nextDigest, signature, sessionKey, sessionSignature } = message;
        if (sessionKey !== undefined) {
            if (!(await this.orbitTakesSessionKeys())) return this.busy(OLD_ORBIT_RETRY_SECONDS);
            this.hasSessionKey = true;
        }
        const answer = await this.ask("signin", {
            publicKey: this.publicKey,
            firmwareVersion,
            challenge,
            secret,
            nextDigest,
            signature,
            ...(sessionKey === undefined ? {} : { sessionKey, sessionSignature }),
            address: this.address,
        });
        if (answer.kind !== "ok") return this.turnedDown(answer);
        await this.enter(answer.data, "signed_in");
    }

    private async enter(data: Record<string, unknown>, event: "linked" | "signed_in"): Promise<void> {
        const { token, expiresAt } = data;
        if (typeof token !== "string") return this.busy();
        const session = {
            token,
            tokenEnds: Date.parse(String(expiresAt)) || Date.now() + 60 * 60_000,
            askedAt: 0,
        };
        this.stale = 0;
        this.pairing = undefined;
        this.greeted = true;
        clearTimeout(this.deadline);
        this.settle();
        if (!this.host.hold(this.publicKey!, this, data.waiting !== true)) return;
        this.host.counts.add(event);
        if (data.waiting === true) {
            this.wait(session);
            // Every sign-in is answered, and `asking` says whether the digits on its screen still stand
            return this.send({ t: "waiting", asking: this.locked!.asking });
        }
        this.open(session, data, "linked");
    }

    /** Told what is its owner's, and followed from here on. */
    private open(session: Session, data: Record<string, unknown>, as: "linked" | "open"): void {
        const shown = { name: cleanName(data.name), seats: cleanSeats(data.seats) };
        this.locked = undefined;
        this.linked = { ...session, shown: JSON.stringify(shown) };
        this.send({ t: as, ...shown });
        this.pollLater(this.linked);
    }

    /** Without the owner's OK. */
    private wait(session: Session): void {
        const before = this.locked;
        this.linked = undefined;
        this.locked = { ...session, asking: before?.asking ?? false };
        if (!before) this.host.counts.add("waiting");
        this.pollLater(this.locked);
    }

    private async askForOk(locked: Waiting): Promise<void> {
        const answer = await this.ask("request", { token: locked.token, address: this.address });
        // The token ran out or the link changed: only a sign-in says which
        if (answer.kind === "refused") return this.askToSignIn(locked);
        if (answer.kind !== "ok") return this.busy(answer.kind === "busy" ? answer.retryIn : undefined);
        if (answer.data.open === true) return this.poll(locked);
        const { code, expiresIn } = answer.data;
        // Orbit chooses what the screen shows: here it is only kept short and plain
        if (typeof code !== "string" || !/^[\w-]{1,32}$/.test(code)) return this.busy();
        locked.asking = true;
        this.host.counts.add("asked");
        this.send({ t: "request", code, expiresIn: Math.max(1, Math.round(Number(expiresIn)) || 600) });
        this.pollLater(locked);
    }

    private stopBeingLinked(): void {
        if (!this.linked && !this.locked) return;
        this.linked = undefined;
        this.locked = undefined;
        clearTimeout(this.timer);
        this.arm(this.host.timings.signInMs);
    }

    /** Asks Orbit again and again while this is the connection's state. */
    private pollLater(state: Linked | Waiting): void {
        clearTimeout(this.timer);
        const every =
            "asking" in state && state.asking
                ? ASKING_POLL_SECONDS * this.host.timings.secondMs
                : this.host.timings.linkedPollMs;
        this.timer = setTimeout(
            () =>
                this.run(async () => {
                    if (this.linked !== state && this.locked !== state) return;
                    await this.poll(state);
                    if (this.linked === state || this.locked === state) this.pollLater(state);
                }),
            every
        );
    }

    private async poll(state: Linked | Waiting): Promise<void> {
        if (Date.now() > state.tokenEnds - this.host.timings.renewBeforeMs) await this.askToSignIn(state);
        const answer = await this.ask("device", {
            token: state.token,
        });
        // A refused token is not the end of the link (a Brick taken off ends it too): only a refused sign-in is
        if (answer.kind === "refused") return this.askToSignIn(state);
        if (answer.kind !== "ok") return;
        const { token, tokenEnds, askedAt } = state;
        if (answer.data.waiting === true) {
            // The OK ran out, or another run of the device got one
            if (!("asking" in state)) {
                this.wait({ token, tokenEnds, askedAt });
                return this.send({ t: "locked" });
            }
            // The request ran out or was mistyped too often
            if (state.asking && answer.data.asking !== true) {
                state.asking = false;
                this.send({ t: "locked" });
            }
            return;
        }
        if ("asking" in state) {
            // The owner said yes to this one: it takes the device over from whichever had it
            this.host.takeOver(this.publicKey!, this);
            this.host.counts.add("let_in");
            return this.open({ token, tokenEnds, askedAt }, answer.data, "open");
        }
        const shown = {
            name: cleanName(answer.data.name),
            seats: cleanSeats(answer.data.seats),
        };
        const text = JSON.stringify(shown);
        if (text === state.shown) return;
        state.shown = text;
        this.host.counts.add("bricks_changed");
        this.send({ t: "bricks", ...shown });
    }

    private async askToSignIn(session: Session): Promise<void> {
        if (Date.now() - session.askedAt < this.host.timings.askAgainMs) return;
        session.askedAt = Date.now();
        await this.challenge(true);
    }
}
