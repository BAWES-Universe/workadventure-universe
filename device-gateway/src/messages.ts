// The messages between a device and the gateway (build briefs steps 3 and 4). From a device only these types with
// exactly these fields are taken. To a device goes plain text, cleaned and cut, in frames of at most 4 KB.
import type { Seat } from "./orbit.ts";

export const MAX_FRAME_BYTES = 4096;
export const NAME_MAX = 40;
const FIELD_MAX = 200;

const APP_END_REASONS = ["error", "too_slow", "too_much_memory", "bad_start", "old_engine"] as const;
type AppEndReason = (typeof APP_END_REASONS)[number];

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
    // A spoken turn: what is coming, then (as binary frames) the sound, then that it is whole
    | { t: "turn"; turn: string; seat: string; bytes: number; sha256: string; seconds: number }
    | { t: "turn_end"; turn: string }
    | { t: "turn_ask"; turn: string }
    | { t: "turn_stop"; turn: string }
    // `whole`: the voice played to its natural end on a working speaker. A board from before never says it
    | { t: "turn_done"; turn: string; whole?: 1 }
    // Their button under "shall I make it?": `later` is no button for half a minute
    | { t: "turn_say"; turn: string; say: "yes" | "no" | "later" }
    // Small apps (`apps.ts`): the board says which engine runs them, then asks for the text of the ones it hasn't
    | { t: "apps_have"; engine: number }
    | { t: "app_get"; id: string; revision: number }
    // An app stopped: one of a fixed list of reasons and a line number, never words of the app's
    | { t: "app_ended"; id: string; revision: number; reason: AppEndReason; line: number }
    | { t: "app_back"; id: string; revision: number }
    // A signed-out board erased its apps: it has no token then, so it signs a challenge
    | { t: "apps_wiped"; challenge: string; signature: string };

const FIELDS: Record<DeviceMessage["t"], string[]> = {
    hello: ["v", "publicKey"],
    start: ["algorithm", "model", "firmwareVersion", "challenge", "signature"],
    answer: ["deviceCode", "answer", "approval", "nextDigest", "signature"],
    signin: ["firmwareVersion", "challenge", "secret", "nextDigest", "signature"],
    again: ["deviceCode"],
    turn: ["turn", "seat", "bytes", "sha256", "seconds"],
    turn_end: ["turn"],
    turn_ask: ["turn"],
    turn_stop: ["turn"],
    turn_done: ["turn"],
    turn_say: ["turn", "say"],
    apps_have: ["engine"],
    app_get: ["id", "revision"],
    app_ended: ["id", "revision", "reason", "line"],
    app_back: ["id", "revision"],
    apps_wiped: ["challenge", "signature"],
};
/** The fields that are whole numbers above zero; every other field is text. `line` alone may be zero. */
const NUMBERS = new Set(["bytes", "seconds", "engine", "revision", "line"]);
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
            if (typeof given !== "number" || !Number.isSafeInteger(given) || given < (field === "line" ? 0 : 1))
                return null;
        } else if (typeof given !== "string" || given.length > FIELD_MAX) return null;
    }
    if (type === "answer" && message.answer !== "link" && message.answer !== "refuse") return null;
    if (typeof message.turn === "string" && !TURN.test(message.turn)) return null;
    if (type === "turn_say" && message.say !== "yes" && message.say !== "no" && message.say !== "later") return null;
    if (typeof message.id === "string" && !message.id) return null;
    if (type === "app_ended" && !(APP_END_REASONS as readonly unknown[]).includes(message.reason)) return null;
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

/**
 * The frame for a message. A list too long for one frame loses its last entries, and `more` says how many: the device
 * shows it, so that nobody agrees to a Brick without being told of it.
 */
export function frame(message: Record<string, unknown>): string {
    let text = JSON.stringify(message);
    const key = ["seats", "bricks", "apps"].find((name) => Array.isArray(message[name]));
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
