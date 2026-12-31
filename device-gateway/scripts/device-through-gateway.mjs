#!/usr/bin/env node
// A test device that goes through a running gateway to a test Orbit, so the whole path runs without a board.
//
//   GATEWAY_URL=ws://localhost:8840/v1 node scripts/device-through-gateway.mjs
//
// It starts a link, prints the address and the six digits, waits while you approve it in Orbit, presses Link (or No with
// --no), drops the connection, signs in again with its key and then prints every change until you stop it. Key and
// secrets live only in this run. For a test server and a test account.
//
// With --sealed it is a device with a chip-sealed key (PS256): its signatures name the server, which is the gateway's
// host unless DEVICE_SERVER_NAME says otherwise, and must be Orbit's BRICK_DEVICE_HOST. With --unlink as well, it says
// bye instead of staying on, as after Unlink on the device.
import { constants, createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { WebSocket } from "ws";

const url = process.env.GATEWAY_URL ?? "ws://localhost:8840/v1";
const sealed = process.argv.includes("--sealed");
const unlinking = sealed && process.argv.includes("--unlink");
const host = (process.env.DEVICE_SERVER_NAME ?? new URL(url).hostname).toLowerCase();
const pair = sealed
    ? generateKeyPairSync("rsa", { modulusLength: 3072 })
    : generateKeyPairSync("ec", { namedCurve: "P-256" });
const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
const key = sealed
    ? { key: pair.privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }
    : pair.privateKey;
const signed = (purpose, values) => {
    const first = sealed ? ["universe-device:v2", purpose, host] : ["universe-device:v1", purpose];
    return sign("sha256", Buffer.from([...first, ...values].join("\n")), key).toString("base64url");
};
const digest = (secret) => createHash("sha256").update(secret).digest("hex");
const newSecret = () => randomBytes(32).toString("base64url");
const model = "Test device (script)";
const firmwareVersion = "0.0.0";
let secret = newSecret();
let pending = null;
let deviceCode = null;
let linkedOnce = false;

const say = (line) => console.log(line);
/** A list too long for one frame says how many it left out. */
const more = (message) => (message.more ? ` and ${message.more} more` : "");

function connect(begin) {
    const ws = new WebSocket(url);
    // What was asked last: after `busy` it is asked again, as a device does
    let asked = null;
    let again = null;
    const send = (message) => {
        asked = message;
        ws.send(JSON.stringify(message));
    };
    ws.on("open", () => send({ t: "hello", v: 1, publicKey }));
    ws.on("error", (error) => say(`Connection trouble: ${error.message}`));
    ws.on("close", (code) => {
        clearTimeout(again);
        say(`Closed (${code})`);
    });
    ws.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.t !== "busy") clearTimeout(again);
        switch (message.t) {
            case "challenge": {
                const { challenge } = message;
                if (begin === "start") {
                    return send({
                        t: "start",
                        algorithm: sealed ? "PS256" : "ES256",
                        model,
                        firmwareVersion,
                        challenge,
                        signature: signed("start", [challenge, publicKey, model, firmwareVersion]),
                    });
                }
                if (begin === "bye") {
                    const link = digest(secret);
                    return send({ t: "bye", challenge, link, signature: signed("bye", [challenge, publicKey, link]) });
                }
                // A sealed device's link secret stays; the other kind changes it at each sign-in
                if (!sealed) pending ??= newSecret();
                const nextDigest = sealed ? "" : digest(pending);
                const values = [challenge, publicKey, firmwareVersion, digest(secret), ...(sealed ? [] : [nextDigest])];
                return send({
                    t: "signin",
                    firmwareVersion,
                    challenge,
                    secret,
                    nextDigest,
                    signature: signed("signin", values),
                });
            }
            case "pairing":
                deviceCode = message.deviceCode;
                return say(`Open (as a test account): ${message.link}\nDigits on the screen: ${message.code}`);
            case "confirm": {
                say(
                    `Link to ${message.owner}?  ${message.bricks.map((brick) => brick.name).join(", ")}${more(message)}`
                );
                const answer = process.argv.includes("--no") ? "refuse" : "link";
                const nextDigest = answer === "link" ? digest(secret) : "";
                return send({
                    t: "answer",
                    deviceCode,
                    answer,
                    approval: message.approval,
                    nextDigest,
                    signature: signed("confirm", [deviceCode, answer, message.approval, nextDigest]),
                });
            }
            case "linked":
                if (pending) [secret, pending] = [pending, null];
                say(
                    `Linked as “${message.name}”: ${message.seats.map((seat) => seat.name).join(", ")}${more(message)}`
                );
                if (!linkedOnce) {
                    linkedOnce = true;
                    ws.removeAllListeners("message");
                    ws.close();
                    connect(unlinking ? "bye" : "signin");
                }
                return;
            case "bricks":
                return say(
                    `Now “${message.name}”: ${message.seats.map((seat) => seat.name).join(", ")}${more(message)}`
                );
            case "busy":
                say(JSON.stringify(message));
                clearTimeout(again);
                again = setTimeout(() => send(asked), message.retryIn * 1000);
                return;
            case "pairing_state":
                // Linked already: the next challenge is signed in with
                if (message.state === "linked") begin = "signin";
                return say(JSON.stringify(message));
            default:
                say(JSON.stringify(message));
                if (["ended", "unlinked", "refused", "over", "bye_ok"].includes(message.t)) ws.close();
        }
    });
}

connect("start");
