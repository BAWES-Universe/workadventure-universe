import { createHmac } from "node:crypto";

/** A shorter secret counts as unset. */
export const CHAT_LINK_PROOF_MIN_SECRET_LENGTH = 32;

/**
 * One line at start-up when the admin API is in use but the shared secret is missing or too short: nothing is then signed, so the admin
 * does not stamp anyone's chat link and team answers to paused checks wait. Never says the secret itself, or how long it is.
 */
export function chatLinkProofWarning(secret: string | undefined, adminApiUrl: string | undefined): string | undefined {
    if (!adminApiUrl || (secret && secret.length >= CHAT_LINK_PROOF_MIN_SECRET_LENGTH)) return undefined;
    return `CHAT_LINK_PROOF_SECRET is ${
        secret ? "shorter than" : "not set to"
    } ${CHAT_LINK_PROOF_MIN_SECRET_LENGTH} characters: checked chat IDs are sent to the admin unsigned, so goal-answer delivery will wait until it is set (the same value as in the admin).`;
}

/**
 * Proof, for the admin, that the game itself checked this chat ID with the Matrix server for this member:
 * HMAC-SHA256 (key: the secret as UTF-8) of `chat-link-v1\n{identifier}\n{chatId}\n{issuedAt}`, with the identifier exactly as it goes
 * in the path before URL-encoding and `issuedAt` in whole Unix seconds (UTC). The admin accepts it within 120 seconds of its own clock.
 * Without a long enough secret there are no headers, and the request is the one it always was.
 */
export function chatLinkProofHeaders(
    secret: string | undefined,
    identifier: string,
    chatId: string,
    nowMs: number = Date.now()
): Record<string, string> {
    if (!secret || secret.length < CHAT_LINK_PROOF_MIN_SECRET_LENGTH) return {};
    const issuedAt = String(Math.floor(nowMs / 1000));
    const signature = createHmac("sha256", Buffer.from(secret, "utf8"))
        .update(`chat-link-v1\n${identifier}\n${chatId}\n${issuedAt}`, "utf8")
        .digest("hex");
    return { "X-Chat-Link-Issued-At": issuedAt, "X-Chat-Link-Signature": signature };
}
