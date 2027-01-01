import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { SpaceEvent } from "@workadventure/messages";

type SpaceEventOneof = NonNullable<SpaceEvent["event"]>;

/** As many as one upload takes. */
const MAX_RECEIPTS = 10;
/** The longest receipt the uploader hands out (uploader/src/Service/UploadReceipt.ts). */
const MAX_RECEIPT_CHARS = 4096;

/** A link without what may change between two signings of it: where the file is. Null for what is no link. */
function placeOf(link: string): { place: string; file: string } | null {
    try {
        const { origin, pathname } = new URL(link);
        return { place: `${origin}${pathname}`, file: decodeURIComponent(pathname.split("/").pop() ?? "") };
    } catch {
        return null;
    }
}

/**
 * The uploader's id of the file a receipt names, and where the uploader said it can be read, or null unless the uploader
 * signed it, for this sender's upload, and it has not run out. The format and key are the uploader's
 * (uploader/src/Service/UploadReceipt.ts).
 */
function fileOf(receipt: string, sender: string, secret: string, now: number): { fid: string; loc: unknown } | null {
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
    const { iss, v, kid, sub, fid, exp, loc } = claims as Record<string, unknown>;
    if (iss !== "uploader" || v !== 1 || kid !== "r1" || sub !== sender) return null;
    return typeof exp === "number" && exp >= now && typeof fid === "string" && fid !== "" ? { fid, loc } : null;
}

/**
 * A nearby chat message's upload receipts stop here: a receipt names its uploader (for an account that can be their email),
 * which nobody else in the chat may learn. What goes on is only which files the receipts show the sender uploaded, so a bot
 * server knows whose a file is. Whatever the client put there itself is replaced.
 *
 * A receipt is for the file where the uploader put it: an id that a link of this message ends in somewhere else is not
 * proven, or a sender's own receipt would mark another file as theirs. Nor is an id that no link of this message ends in.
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
    const files = sender && secret ? receipts.map((receipt) => fileOf(receipt, sender, secret, now)) : [];
    const { url, galleryUrls } = event.spaceMessage;
    const links = [url, ...(galleryUrls ?? [])].map((link) => (link ? placeOf(link) : null));
    const proven = files.flatMap((file) => {
        if (!file) return [];
        const where = typeof file.loc === "string" ? placeOf(file.loc)?.place : undefined;
        const naming = links.filter((link) => link?.file === file.fid);
        return naming.length > 0 && naming.every((link) => link?.place === where) ? [file.fid] : [];
    });
    return {
        ...event,
        spaceMessage: {
            ...event.spaceMessage,
            uploadReceipts: [],
            provenFileIds: [...new Set(proven)],
        },
    };
}
