import { describe, expect, it } from "vitest";
import { takeOutKeys } from "../KeyRemoval";

// Made-up values that only have the shape of a key
const STRIPE = `sk_live_${"a1B2c3D4e5F6".repeat(2)}`;
const OPENAI = `sk-proj-${"Q7w8E9r0T1y2".repeat(3)}`;
const AWS_ID = "AKIAIOSFODNN7EXAMPLE";
const AWS_SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

describe("takeOutKeys", () => {
    it("says nothing about words with no key", () => {
        expect(takeOutKeys("Here is the plan for our payments")).toBeUndefined();
    });

    it("takes only the key out of a sentence", () => {
        expect(takeOutKeys(`Here is the key for our payments: ${STRIPE}`)).toEqual({
            rest: "Here is the key for our payments:",
            kind: "app",
        });
        expect(takeOutKeys(`use ${OPENAI} please`)).toEqual({ rest: "use please", kind: "ai" });
    });

    it("leaves nothing of a pasted key", () => {
        expect(takeOutKeys(STRIPE)).toEqual({ rest: "", kind: "app" });
        expect(takeOutKeys(`STRIPE_KEY="${STRIPE}"`)?.rest).toBe("");
        expect(takeOutKeys(`Authorization: Bearer ${"abcdEFGHijklMNOP".repeat(2)}`)?.rest).toBe("Authorization:");
    });

    it("takes the secret that comes with a key id", () => {
        expect(takeOutKeys(`${AWS_ID}\n${AWS_SECRET}`)?.rest).toBe("");
        expect(takeOutKeys(`id: ${AWS_ID}\nsecret: ${AWS_SECRET}`)?.rest).toBe("id:\nsecret:");
        expect(takeOutKeys(`aws_access_key_id=${AWS_ID}\naws_secret_access_key = ${AWS_SECRET}`)?.rest).toBe(
            "aws_secret_access_key ="
        );
    });

    it("takes a private key block to its end, or to the end of the words when it was cut", () => {
        const body = `${"MIIEvQIBADANBgkqhkiG9w0BAQEFAASC".repeat(2)}\n${"q".repeat(64)}\nZm9vYmFy`;
        const block = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
        expect(takeOutKeys(`our server key\n${block}\nthanks`)?.rest).toBe("our server key\nthanks");
        expect(takeOutKeys(`-----BEGIN RSA PRIVATE KEY-----\n${body}`)?.rest).toBe("");
    });

    it("keeps a link and ordinary long words", () => {
        expect(
            takeOutKeys(`internationalization docs https://example.com/a1b2c3d4e5f6g7h8i9 key ${STRIPE}`)?.rest
        ).toBe("internationalization docs https://example.com/a1b2c3d4e5f6g7h8i9 key");
    });
});
