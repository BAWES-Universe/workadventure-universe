// The messages between a device and the gateway (build briefs steps 3 and 4). From a device only these types with
// exactly these fields are taken. To a device goes plain text, cleaned and cut, in frames of at most 4 KB.
import type { Seat } from "./orbit.ts";

export const MAX_FRAME_BYTES = 4096;
export const NAME_MAX = 40;
const FIELD_MAX = 200;
/** A sealed device's RSA key is 563 characters and its signature 512: those two fields alone may be longer. */
const LONG_FIELD_MAX = 600;
const LONG_FIELDS = new Set(["publicKey", "signature"]);

/** Which of the two kinds of key a device holds, by its length: Orbit takes no P-256 key over 200 characters. */
export const isSealedKey = (publicKey: string): boolean => publicKey.length > FIELD_MAX;

export type DeviceMessage =
    | { t: "hello"; publicKey: string }
    | {
          t: "start";
          algorithm: string;
          model: string;
          firmwareVersion: string;
          challenge: string;
          signature: string;
      }
    | {
          t: "answer";
          deviceCode: string;
          answer: "link" | "refuse";
          approval: string;
          nextDigest: string;
          signature: string;
      }
    | {
          t: "signin";
          firmwareVersion: string;
          challenge: string;
          secret: string;
          nextDigest: string;
          signature: string;
      }
    | { t: "again"; deviceCode: string }
    // A sealed device after Unlink: the link whose secret has this digest is over
    | { t: "bye"; challenge: string; link: string; signature: string }
    // A spoken turn: what is coming, then (as binary frames) the sound, then that it is whole
    | { t: "turn"; turn: string; seat: string; bytes: number; sha256: string; seconds: number }
    | { t: "turn_end"; turn: string }
    | { t: "turn_ask"; turn: string }
    | { t: "turn_stop"; turn: string }
    // `whole` is what a newer board adds. It is taken and not yet used
    | { t: "turn_done"; turn: string; whole?: 1 };

const FIELDS: Record<DeviceMessage["t"], string[]> = {
    hello: ["v", "publicKey"],
    start: ["algorithm", "model", "firmwareVersion", "challenge", "signature"],
    answer: ["deviceCode", "answer", "approval", "nextDigest", "signature"],
    signin: ["firmwareVersion", "challenge", "secret", "nextDigest", "signature"],
    again: ["deviceCode"],
    bye: ["challenge", "link", "signature"],
    turn: ["turn", "seat", "bytes", "sha256", "seconds"],
    turn_end: ["turn"],
    turn_ask: ["turn"],
    turn_stop: ["turn"],
    turn_done: ["turn"],
};
/** The fields that are whole numbers above zero; every other field is text. */
const NUMBERS = new Set(["bytes", "seconds"]);
/** A turn's name, made on the board: 16 random bytes in base64url. */
const TURN = /^dev:[A-Za-z0-9_-]{22}$/;

/** The message, or null for anything that is not exactly one of the above. */
export function readDeviceMessage(text: string): DeviceMessage | null {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const message = value as Record<string, unknown>;
    const type = message.t;
    if (typeof type !== "string" || !Object.prototype.hasOwnProperty.call(FIELDS, type)) return null;
    const fields = FIELDS[type as DeviceMessage["t"]];
    // The one field a board may leave out, and only ever with this value
    const whole = type === "turn_done" && Object.prototype.hasOwnProperty.call(message, "whole");
    if (whole && message.whole !== 1) return null;
    if (Object.keys(message).length !== fields.length + 1 + (whole ? 1 : 0)) return null;
    for (const field of fields) {
        const given = message[field];
        if (field === "v") {
            if (given !== 1) return null;
        } else if (NUMBERS.has(field)) {
            if (typeof given !== "number" || !Number.isSafeInteger(given) || given < 1) return null;
        } else if (typeof given !== "string" || given.length > (LONG_FIELDS.has(field) ? LONG_FIELD_MAX : FIELD_MAX))
            return null;
    }
    if (type === "answer" && message.answer !== "link" && message.answer !== "refuse") return null;
    if (typeof message.turn === "string" && !TURN.test(message.turn)) return null;
    if (type === "turn") {
        const { seat, sha256 } = message as { seat: string; sha256: string };
        if (!seat || seat.length > 64 || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    }
    return message as unknown as DeviceMessage;
}

// Controls, line and paragraph separators, the marks that change the direction of text, and half characters
const UNSHOWN = /[\p{Cc}\p{Cs}\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu;

/** Plain text, cleaned and cut. */
export function cleanText(value: unknown, max: number): string {
    if (typeof value !== "string") return "";
    return Array.from(value.replace(UNSHOWN, "").trim()).slice(0, max).join("").trim();
}

export const cleanName = (value: unknown): string => cleanText(value, NAME_MAX);

const cleanLook = (value: unknown): string | null =>
    typeof value === "string" && /^[\x20-\x7e]{1,80}$/.test(value) ? value : null;

const list = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value)
        ? value.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object")
        : [];

export const cleanSeats = (value: unknown): Seat[] =>
    list(value).flatMap((entry) =>
        typeof entry.seat === "string" && entry.seat.length <= 64
            ? [
                  {
                      seat: entry.seat,
                      name: cleanName(entry.name),
                      look: cleanLook(entry.look),
                  },
              ]
            : []
    );

export const cleanBricks = (value: unknown): { name: string; look: string | null }[] =>
    list(value).map((entry) => ({
        name: cleanName(entry.name),
        look: cleanLook(entry.look),
    }));

/** An answer too long for one frame loses the end of what is only read, `rest`, and then says there is more. */
function frameAnswer(message: Record<string, unknown> & { rest: string }): string {
    const { rest, ...others } = message;
    const kept = Array.from(rest);
    let text = JSON.stringify(message);
    while (Buffer.byteLength(text) > MAX_FRAME_BYTES && kept.length > 0) {
        // No character takes more than four bytes, so this never drops more than it must
        kept.length = Math.max(0, kept.length - Math.ceil((Buffer.byteLength(text) - MAX_FRAME_BYTES) / 4));
        const head = kept.join("");
        const space = head.lastIndexOf(" ");
        const cut = (space > head.length / 2 ? head.slice(0, space) : head).trimEnd();
        text = JSON.stringify({ ...others, more: true, ...(cut ? { rest: `${cut}…` } : {}) });
    }
    return text;
}

/**
 * The frame for a message. A list too long for one frame loses its last entries, and `more` says how many: the device
 * shows it, so that nobody agrees to a Brick without being told of it.
 */
export function frame(message: Record<string, unknown>): string {
    let text = JSON.stringify(message);
    if (typeof message.rest === "string") return frameAnswer({ ...message, rest: message.rest });
    const key = Array.isArray(message.seats) ? "seats" : Array.isArray(message.bricks) ? "bricks" : null;
    if (!key) return text;
    const entries = [...(message[key] as unknown[])];
    let more = 0;
    while (Buffer.byteLength(text) > MAX_FRAME_BYTES && entries.length > 0) {
        entries.pop();
        more++;
        text = JSON.stringify({ ...message, [key]: entries, more });
    }
    return text;
}
