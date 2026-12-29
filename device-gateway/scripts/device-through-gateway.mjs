#!/usr/bin/env node
// A test device that goes through a running gateway to a test Orbit, so the whole path runs without a board.
//
//   GATEWAY_URL=ws://localhost:8840/v1 node scripts/device-through-gateway.mjs
//
// It starts a link, prints the address and the six digits, waits while you approve it in Orbit, presses Link (or No with
// --no), drops the connection, signs in again with its key and then prints every change until you stop it. Key and
// secrets live only in this run. For a test server and a test account.
//
// --session makes a second key for the run, as a board that needs its owner's OK after a restart does. --restart (which
// implies it) makes a new one for the sign-in after the drop, so the script waits, asks for the OK and shows its four
// digits.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { WebSocket } from "ws";

const url = process.env.GATEWAY_URL ?? "ws://localhost:8840/v1";
const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
const signed = (purpose, values) =>
    sign("sha256", Buffer.from(["universe-device:v1", purpose, ...values].join("\n")), pair.privateKey).toString(
        "base64url"
    );
const digest = (secret) => createHash("sha256").update(secret).digest("hex");
const newSecret = () => randomBytes(32).toString("base64url");
const model = "Test device (script)";
const firmwareVersion = "0.0.0";
const restart = process.argv.includes("--restart");
function newSession() {
    const made = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const key = made.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
    const proof = (about) => ({
        sessionKey: key,
        sessionSignature: sign(
            "sha256",
            Buffer.from(["universe-device:v1", "session", about, publicKey, key].join("\n")),
            made.privateKey
        ).toString("base64url"),
    });
    return { key, proof };
}
let session = restart || process.argv.includes("--session") ? newSession() : null;
let secret = newSecret();
let pending = null;
let deviceCode = null;
let linkedOnce = false;

const say = (line) => console.log(line);

function connect(begin) {
    const ws = new WebSocket(url);
    const send = (message) => ws.send(JSON.stringify(message));
    ws.on("open", () => send({ t: "hello", v: 1, publicKey }));
    ws.on("error", (error) => say(`Connection trouble: ${error.message}`));
    ws.on("close", (code) => say(`Closed (${code})`));
    ws.on("message", (data) => {
        const message = JSON.parse(data.toString());
        switch (message.t) {
            case "challenge": {
                const { challenge } = message;
                if (begin === "start") {
                    return send({
                        t: "start",
                        algorithm: "ES256",
                        model,
                        firmwareVersion,
                        challenge,
                        signature: signed("start", [challenge, publicKey, model, firmwareVersion]),
                    });
                }
                pending ??= newSecret();
                const nextDigest = digest(pending);
                return send({
                    t: "signin",
                    firmwareVersion,
                    challenge,
                    secret,
                    nextDigest,
                    signature: signed("signin", [
                        challenge,
                        publicKey,
                        firmwareVersion,
                        digest(secret),
                        nextDigest,
                        ...(session ? [session.key] : []),
                    ]),
                    ...session?.proof(challenge),
                });
            }
            case "pairing":
                deviceCode = message.deviceCode;
                return say(`Open (as a test account): ${message.link}\nDigits on the screen: ${message.code}`);
            case "confirm": {
                say(`Link to ${message.owner}?  ${message.bricks.map((brick) => brick.name).join(", ")}`);
                const answer = process.argv.includes("--no") ? "refuse" : "link";
                const nextDigest = answer === "link" ? digest(secret) : "";
                return send({
                    t: "answer",
                    deviceCode,
                    answer,
                    approval: message.approval,
                    nextDigest,
                    signature: signed("confirm", [
                        deviceCode,
                        answer,
                        message.approval,
                        nextDigest,
                        ...(session && answer === "link" ? [session.key] : []),
                    ]),
                    ...(answer === "link" ? session?.proof(deviceCode) : {}),
                });
            }
            case "linked":
                if (pending) [secret, pending] = [pending, null];
                say(`Linked as “${message.name}”: ${message.seats.map((seat) => seat.name).join(", ")}`);
                if (!linkedOnce) {
                    linkedOnce = true;
                    ws.removeAllListeners("message");
                    ws.close();
                    if (restart) session = newSession();
                    connect("signin");
                }
                return;
            case "waiting":
                if (pending) [secret, pending] = [pending, null];
                say("Waiting for the owner's OK. Nothing of theirs is sent.");
                if (!message.asking) send({ t: "ask" });
                return;
            case "request":
                return say(`Type on the phone: ${message.code} (${message.expiresIn} seconds)`);
            case "open":
                return say(`Let in as “${message.name}”: ${message.seats.map((seat) => seat.name).join(", ")}`);
            case "bricks":
                return say(`Now “${message.name}”: ${message.seats.map((seat) => seat.name).join(", ")}`);
            default:
                say(JSON.stringify(message));
                if (message.t === "ended" || message.t === "unlinked" || message.t === "refused") ws.close();
        }
    });
}

connect("start");
