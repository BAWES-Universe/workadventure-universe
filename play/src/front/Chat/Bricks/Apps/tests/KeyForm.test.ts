import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { openKeyForm: vi.fn(() => Promise.resolve("form-1")) },
}));
vi.mock("../AppsStore", () => ({ loadMyApps: vi.fn(() => Promise.resolve(undefined)) }));

import { get } from "svelte/store";
import { afterKeySaved, isModeChange, keyProblemOf, keySaves, parseKeyForm } from "../KeyForm";

const form = {
    id: "f1",
    mode: "prefilled",
    name: "Example Pay",
    short: "Example",
    keyLabel: "Example key",
    keyHint: "sk_test_…",
    helpUrl: "https://docs.examplepay.com/keys",
    host: "api.examplepay.com",
    hostReadable: null,
    source: null,
    differentSite: false,
    check: "Look up a charge",
    tapCheck: null,
    payments: null,
    replacing: { keyLast4: "ab12", mode: "test" },
    triesLeft: 5,
};

describe("reading the safe form", () => {
    it("reads what Orbit shows, with or without its wrapper", () => {
        expect(parseKeyForm({ form })?.short).toBe("Example");
        const read = parseKeyForm(form);
        expect(read?.host).toBe("api.examplepay.com");
        expect(read?.replacing).toEqual({ keyLast4: "ab12", mode: "test" });
        expect(read?.triesLeft).toBe(5);
    });

    it("reads where buyers pay and what counts as paid, and nothing when there is no payment", () => {
        const payments = { checkoutHosts: ["examplepay.com"], paidWhen: ["CAPTURED"], testAndLive: true };
        expect(parseKeyForm({ ...form, payments })?.payments).toEqual(payments);
        expect(parseKeyForm({ ...form, payments: null })?.payments).toBeNull();
        expect(parseKeyForm({ ...form, payments: { checkoutHosts: [], paidWhen: ["x"] } })?.payments).toBeNull();
        expect(
            parseKeyForm({ ...form, payments: { checkoutHosts: ["a.example", 3], paidWhen: [] } })?.payments
        ).toEqual({
            checkoutHosts: ["a.example"],
            paidWhen: [],
            testAndLive: false,
        });
    });

    it("reads the request a tap would send, with where the key goes, and nothing unless every part is plain", () => {
        const tapCheck = {
            method: "GET",
            url: "https://api.shiplink.com/v1/parcels/check",
            keyIn: { in: "header", name: "X-Api-Key" },
            headers: [
                { name: "accept", value: "application/json" },
                { name: "x-api-key", value: "‹your key›" },
            ],
            body: null,
        };
        const onShipLink = { ...form, host: "api.shiplink.com" };
        expect(parseKeyForm({ ...onShipLink, tapCheck })?.tapCheck).toEqual(tapCheck);
        // The request is shown only when it goes to the host the form names
        expect(
            parseKeyForm({
                ...form,
                host: "api.examplepay.com",
                tapCheck: { ...tapCheck, url: "https://api.shiplink.com/x" },
            })?.tapCheck
        ).toBeNull();
        expect(
            parseKeyForm({
                ...form,
                host: "api.shiplink.com",
                tapCheck: { ...tapCheck, url: "https://API.shiplink.com/x" },
            })?.tapCheck?.url
        ).toBe("https://API.shiplink.com/x");
        // A header that is not a name and a value is dropped, and Orbit sending none shows none
        expect(
            parseKeyForm({
                ...onShipLink,
                tapCheck: { ...tapCheck, headers: [{ name: "a", value: "b" }, { name: "c" }, 3] },
            })?.tapCheck?.headers
        ).toEqual([{ name: "a", value: "b" }]);
        expect(
            parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, headers: undefined } })?.tapCheck?.headers
        ).toEqual([]);
        expect(
            parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, keyIn: { in: "query", name: "api_key" } } })
                ?.tapCheck?.keyIn
        ).toEqual({
            in: "query",
            name: "api_key",
        });
        expect(parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, body: '{"id":"check"}' } })?.tapCheck?.body).toBe(
            '{"id":"check"}'
        );
        // No tap when Orbit sent none, or when any part is not what the form can show as the exact request
        expect(parseKeyForm(onShipLink)?.tapCheck).toBeNull();
        expect(parseKeyForm({ ...onShipLink, tapCheck: undefined })?.tapCheck).toBeNull();
        expect(
            parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, url: "http://api.shiplink.com/x" } })?.tapCheck
        ).toBeNull();
        expect(
            parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, url: "https://a.example/x y" } })?.tapCheck
        ).toBeNull();
        expect(parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, method: "get it" } })?.tapCheck).toBeNull();
        expect(
            parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, keyIn: { in: "body", name: "k" } } })?.tapCheck
        ).toBeNull();
        expect(
            parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, keyIn: { in: "header" } } })?.tapCheck
        ).toBeNull();
        expect(parseKeyForm({ ...onShipLink, tapCheck: "GET https://x.example" })?.tapCheck).toBeNull();
    });

    it("drops a help link that is not a plain https address", () => {
        expect(parseKeyForm({ ...form, helpUrl: "javascript:alert(1)" })?.helpUrl).toBeNull();
        expect(parseKeyForm({ ...form, helpUrl: "http://x.example" })?.helpUrl).toBeNull();
        expect(parseKeyForm({ ...form, helpUrl: "https://x.example/help" })?.helpUrl).toBe("https://x.example/help");
    });

    it("reads nothing out of something that is not a form", () => {
        expect(parseKeyForm(undefined)).toBeUndefined();
        expect(parseKeyForm({ id: "f1" })).toBeUndefined();
        expect(parseKeyForm("form")).toBeUndefined();
    });

    it("never carries more than the words and the key's end", () => {
        const read = parseKeyForm({ ...form, key: "sk_live_secret", secret: "x" }) as unknown as Record<
            string,
            unknown
        >;
        expect(JSON.stringify(read)).not.toContain("sk_live_secret");
    });
});

describe("what went wrong with a key", () => {
    it("maps Orbit's codes to the sheet's words", () => {
        const code = (value: string) => Object.assign(new Error("x"), { code: value });
        expect(keyProblemOf(code("rejected"))).toBe("rejected");
        expect(keyProblemOf(code("invalid_key"))).toBe("invalid");
        expect(keyProblemOf(code("unreachable"))).toBe("unreachable");
        expect(keyProblemOf(code("expired"))).toBe("expired");
        expect(keyProblemOf(code("not_found"))).toBe("expired");
        expect(keyProblemOf(code("used"))).toBe("used");
        expect(keyProblemOf(code("too_many"))).toBe("tooMany");
        expect(keyProblemOf(new Error("boom"))).toBe("other");
        expect(keyProblemOf(undefined)).toBe("other");
    });

    it("asks to be sure only for a change between a test and a real key", () => {
        expect(isModeChange(Object.assign(new Error("x"), { code: "mode_change" }))).toBe(true);
        expect(isModeChange(Object.assign(new Error("x"), { code: "rejected" }))).toBe(false);
        expect(isModeChange(null)).toBe(false);
    });
});

describe("after a key is saved", () => {
    it("tells the pages that show a key (its end and mode) to read themselves again, once per saved key", async () => {
        const before = get(keySaves);
        await afterKeySaved();
        expect(get(keySaves)).toBe(before + 1);
        await afterKeySaved();
        expect(get(keySaves)).toBe(before + 2);
    });
});
