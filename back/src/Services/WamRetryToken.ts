import { createHmac, randomUUID } from "crypto";
import { SECRET_KEY } from "../Enum/EnvironmentVariable";

const VALID_FOR_MS = 5 * 60_000;

/**
 * The `_wamRetry` value of a confirmed WAM read: a fresh one each time, signed so that map-storage knows it may
 * compare its copy with the file first. map-storage checks it in FileFetcher/WamRetryToken.ts.
 */
export function wamRetryToken(secret = SECRET_KEY, now = Date.now()): string {
    if (!secret) return randomUUID();
    const signed = `${now + VALID_FOR_MS}.${randomUUID()}`;
    return `${signed}.${createHmac("sha256", secret).update(`wam-confirm:${signed}`).digest("base64url")}`;
}
