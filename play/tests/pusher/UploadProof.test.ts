import { createHmac, hkdfSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SpaceEvent } from "@workadventure/messages";
import { withProvenUploads } from "../../src/pusher/models/UploadProof";

const SECRET = "test-secret";
const NOW = 1_800_000_000_000;

/** A receipt as the uploader signs one (uploader/src/Service/UploadReceipt.ts). */
function receipt(claims: Record<string, unknown> = {}, secret = SECRET): string {
    const body = Buffer.from(
        JSON.stringify({
            iss: "uploader",
            v: 1,
            kid: "r1",
            sub: "alice@example.com",
            fid: "a.png",
            loc: "https://cdn.test/a.png",
            exp: NOW + 1000,
            ...claims,
        })
    ).toString("base64url");
    const key = Buffer.from(hkdfSync("sha256", secret, "universe-upload-receipt", "receipt:r1", 32));
    return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}

function message(uploadReceipts: string[], provenFileIds: string[] = []): NonNullable<SpaceEvent["event"]> {
    return {
        $case: "spaceMessage",
        spaceMessage: {
            message: "",
            characterTextures: [],
            url: "https://cdn.test/a.png",
            galleryUrls: [],
            fileNames: [],
            voiceWaveform: [],
            uploadReceipts,
            provenFileIds,
        },
    };
}

function proven(event: NonNullable<SpaceEvent["event"]>, sender: string | undefined = "alice@example.com") {
    const out = withProvenUploads(event, sender, SECRET, NOW);
    if (out.$case !== "spaceMessage") throw new Error("not a message");
    return out.spaceMessage;
}

describe("the upload receipts of a nearby chat message", () => {
    it("name the files the sender uploaded, and go no further than the pusher", () => {
        const both = message([receipt(), receipt({ fid: "b.pdf", loc: "https://cdn.test/b.pdf" })]);
        if (both.$case !== "spaceMessage") throw new Error("not a message");
        both.spaceMessage.galleryUrls = ["https://cdn.test/b.pdf"];
        const out = proven(both);
        expect(out.provenFileIds).toEqual(["a.png", "b.pdf"]);
        expect(out.uploadReceipts).toEqual([]);
        expect(out.url).toBe("https://cdn.test/a.png");
    });

    it("prove a file only where the uploader put it", () => {
        const elsewhere = message([receipt()]);
        if (elsewhere.$case !== "spaceMessage") throw new Error("not a message");
        for (const url of ["https://other.test/a.png", "https://cdn.test/theirs/a.png"]) {
            elsewhere.spaceMessage.url = url;
            expect(proven(elsewhere).provenFileIds).toEqual([]);
        }
        // Signed again, the link differs only in what follows the path
        elsewhere.spaceMessage.url = "https://cdn.test/a.png?signature=new";
        expect(proven(elsewhere).provenFileIds).toEqual(["a.png"]);
        elsewhere.spaceMessage.galleryUrls = ["https://other.test/a.png"];
        expect(proven(elsewhere).provenFileIds).toEqual([]);
    });

    it("prove nothing when they are somebody else's, run out, forged or not from the uploader", () => {
        for (const bad of [
            receipt({ sub: "bob@example.com" }),
            receipt({ exp: NOW - 1 }),
            receipt({}, "another-secret"),
            receipt({ iss: "someone" }),
            `${receipt()}.more`,
            "nonsense",
        ]) {
            expect(proven(message([bad])).provenFileIds).toEqual([]);
        }
        expect(proven(message([receipt()]), "").provenFileIds).toEqual([]);
    });

    it("prove no file that no link of the message ends in", () => {
        expect(proven(message([receipt({ fid: "b.pdf", loc: "https://cdn.test/b.pdf" })])).provenFileIds).toEqual([]);
    });

    it("never takes the client's own word for which files are proven", () => {
        expect(proven(message([], ["a.png"])).provenFileIds).toEqual([]);
        const other = message([receipt({ fid: "b.pdf", loc: "https://cdn.test/b.pdf" })], ["a.png"]);
        if (other.$case !== "spaceMessage") throw new Error("not a message");
        other.spaceMessage.url = "https://cdn.test/b.pdf";
        expect(proven(other).provenFileIds).toEqual(["b.pdf"]);
    });

    it("leaves other events as they are", () => {
        const typing: NonNullable<SpaceEvent["event"]> = {
            $case: "spaceIsTyping",
            spaceIsTyping: { isTyping: true, characterTextures: [] },
        };
        expect(withProvenUploads(typing, "alice@example.com", SECRET, NOW)).toBe(typing);
    });
});
