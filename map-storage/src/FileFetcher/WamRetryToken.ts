import { createHmac, timingSafeEqual } from "crypto";
import { SECRET_KEY } from "../Enum/EnvironmentVariable";

let warned = false;

/**
 * Whether a `_wamRetry` value comes from back (signed in back's Services/WamRetryToken.ts). It asks for the room to
 * be compared with its file, which a public file request must not be able to start. Without a shared secret there is
 * no telling who asks, so any value does.
 */
export function isWamRetryFromBack(value: unknown, secret = SECRET_KEY, now = Date.now()): boolean {
    if (!secret) return true;
    const [expires, nonce, signature, ...rest] = typeof value === "string" ? value.split(".") : [];
    if (signature !== undefined && rest.length === 0 && Number(expires) > now) {
        const expected = createHmac("sha256", secret).update(`wam-confirm:${expires}.${nonce}`).digest("base64url");
        const given = Buffer.from(signature);
        if (given.length === expected.length && timingSafeEqual(given, Buffer.from(expected))) return true;
    }
    if (!warned) {
        warned = true;
        console.warn("Ignored a WAM confirmation request. If it came from back, give it the same SECRET_KEY.");
    }
    return false;
}
