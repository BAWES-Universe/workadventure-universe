import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { SpaceEvent } from "@workadventure/messages";

type SpaceEventOneof = NonNullable<SpaceEvent["event"]>;

/** As many as one upload takes. */
const MAX_RECEIPTS = 10;
/** The longest receipt the uploader hands out (uploader/src/Service/UploadReceipt.ts). */
const MAX_RECEIPT_CHARS = 4096;

/**
 * The uploader's id of the file a receipt names, or null unless the uploader signed it, for this sender's upload, and it has
 * not run out. The format and key are the uploader's (uploader/src/Service/UploadReceipt.ts).
 */
function fileOf(receipt: string, sender: string, secret: string, now: number): string | null {
    if (receipt.length > MAX_RECEIPT_CHARS) return null;
    const [body, mac, more] = receipt.split(".");
    if (!body || !mac || more !== undefined) return null;
    const key = Buffer.from(hkdfSync("sha256", secret, "universe-upload-receipt", "receipt:r1", 32));
    const expected = createHmac("sha256", key).update(body).digest();
    const given = Buffer.from(mac, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let claims: unknown;
    try {
        claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
        return null;
    }
    if (typeof claims !== "object" || claims === null) return null;
    const { iss, v, kid, sub, fid, exp } = claims as Record<string, unknown>;
    if (iss !== "uploader" || v !== 1 || kid !== "r1" || sub !== sender) return null;
    return typeof exp === "number" && exp >= now && typeof fid === "string" && fid !== "" ? fid : null;
}

/**
 * A nearby chat message's upload receipts stop here: a receipt names its uploader (for an account that can be their email),
 * which nobody else in the chat may learn. What goes on is only which files the receipts show the sender uploaded, so a bot
 * server knows whose a file is. Whatever the client put there itself is replaced.
 *
 * `sender` is the identifier in the sender's game token, the one the uploader wrote on the receipt.
 */
export function withProvenUploads<E extends SpaceEventOneof>(
    event: E,
    sender: string | undefined,
    secret: string | undefined,
    now: number = Date.now()
): E {
    if (event.$case !== "spaceMessage") return event;
    const receipts = (event.spaceMessage.uploadReceipts ?? []).slice(0, MAX_RECEIPTS);
    const proven = sender && secret ? receipts.map((receipt) => fileOf(receipt, sender, secret, now)) : [];
    return {
        ...event,
        spaceMessage: {
            ...event.spaceMessage,
            uploadReceipts: [],
            provenFileIds: [...new Set(proven.filter((id): id is string => id !== null))],
        },
    };
}
