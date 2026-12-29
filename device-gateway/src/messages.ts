// The messages between a device and the gateway (build brief step 3, section 2). From a device only these types with
// exactly these fields are taken. To a device goes plain text, cleaned and cut, in frames of at most 4 KB.
import type { Seat } from "./orbit.ts";

export const MAX_FRAME_BYTES = 4096;
export const NAME_MAX = 40;
const FIELD_MAX = 200;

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
          sessionKey?: string;
          sessionSignature?: string;
      }
    | {
          t: "signin";
          firmwareVersion: string;
          challenge: string;
          secret: string;
          nextDigest: string;
          signature: string;
          sessionKey?: string;
          sessionSignature?: string;
      }
    | { t: "again"; deviceCode: string }
    /** A waiting device asks for its owner's OK. */
    | { t: "ask" };

const FIELDS: Record<DeviceMessage["t"], string[]> = {
    hello: ["v", "publicKey"],
    start: ["algorithm", "model", "firmwareVersion", "challenge", "signature"],
    answer: ["deviceCode", "answer", "approval", "nextDigest", "signature"],
    signin: ["firmwareVersion", "challenge", "secret", "nextDigest", "signature"],
    again: ["deviceCode"],
    ask: [],
};

/** The key a device made when it started, and its proof: both or neither, on a sign-in or on the press that links. */
const SESSION_FIELDS = ["sessionKey", "sessionSignature"];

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
    let fields = FIELDS[type as DeviceMessage["t"]];
    const session = type === "signin" || (type === "answer" && message.answer === "link");
    if (session && SESSION_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(message, field)))
        fields = [...fields, ...SESSION_FIELDS];
    if (Object.keys(message).length !== fields.length + 1) return null;
    for (const field of fields) {
        const given = message[field];
        if (field === "v") {
            if (given !== 1) return null;
        } else if (typeof given !== "string" || given.length > FIELD_MAX) return null;
    }
    if (type === "answer" && message.answer !== "link" && message.answer !== "refuse") return null;
    return message as unknown as DeviceMessage;
}

// Controls, line and paragraph separators, the marks that change the direction of text, and half characters
const UNSHOWN = /[\p{Cc}\p{Cs}\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu;

export function cleanName(value: unknown): string {
    if (typeof value !== "string") return "";
    return Array.from(value.replace(UNSHOWN, "").trim()).slice(0, NAME_MAX).join("").trim();
}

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
