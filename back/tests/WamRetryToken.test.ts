import { createHmac } from "crypto";
import { describe, expect, it } from "vitest";
import { wamRetryToken } from "../src/Services/WamRetryToken";

describe("the token of a confirmed WAM read", () => {
    it("is signed the way map-storage checks it, and new each time", () => {
        const [expires, nonce, signature] = wamRetryToken("shared", 1_000).split(".");
        expect(Number(expires)).toBe(301_000);
        expect(signature).toBe(
            createHmac("sha256", "shared").update(`wam-confirm:${expires}.${nonce}`).digest("base64url")
        );
        expect(wamRetryToken("shared", 1_000)).not.toContain(nonce);
    });
});
