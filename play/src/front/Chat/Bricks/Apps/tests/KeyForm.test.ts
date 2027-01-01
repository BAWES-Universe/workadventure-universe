import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { openKeyForm: vi.fn(() => Promise.resolve("form-1")) },
}));
vi.mock("../AppsStore", () => ({ loadMyApps: vi.fn(() => Promise.resolve(undefined)) }));

import { get } from "svelte/store";
import {
    afterKeySaved,
    cancelBlocked,
    isModeChange,
    keyProblemOf,
    keySaves,
    parseKeyForm,
    singleFlight,
    tapRequestText,
} from "../KeyForm";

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
        // Orbit sending no list of headers shows no request (see the tests below for a header that cannot be shown)
        expect(parseKeyForm({ ...onShipLink, tapCheck: { ...tapCheck, headers: undefined } })?.tapCheck).toBeNull();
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

describe("the request a tap would send", () => {
    const base = { ...form, host: "api.shiplink.com" };
    const tap = {
        method: "GET",
        url: "https://api.shiplink.com/v1/parcels/check",
        keyIn: { in: "header", name: "X-Api-Key" },
        headers: [{ name: "accept", value: "application/json" }],
        body: null,
    };

    it("is shown with the request line first and one line per header, as they are sent", () => {
        const read = parseKeyForm({ ...base, tapCheck: tap })?.tapCheck;
        expect(read && tapRequestText(read)).toBe(
            "GET https://api.shiplink.com/v1/parcels/check\naccept: application/json"
        );
    });

    it("is not shown at all when it has more headers than can be shown, so nothing is cut off", () => {
        const many = (count: number) =>
            Array.from({ length: count }, (_unused, index) => ({ name: `x-${index}`, value: "v" }));
        expect(parseKeyForm({ ...base, tapCheck: { ...tap, headers: many(10) } })?.tapCheck?.headers).toHaveLength(10);
        expect(parseKeyForm({ ...base, tapCheck: { ...tap, headers: many(11) } })?.tapCheck).toBeNull();
    });

    it("is not shown at all when a header holds a control character or is not a name and a value, so shown is never different from sent", () => {
        const withHeader = (header: unknown) =>
            parseKeyForm({ ...base, tapCheck: { ...tap, headers: [...tap.headers, header] } })?.tapCheck;
        expect(withHeader({ name: "x-a", value: "one\ntwo" })).toBeNull();
        expect(withHeader({ name: "x-a\r", value: "one" })).toBeNull();
        expect(withHeader({ name: "x-a", value: "tab\there" })).toBeNull();
        expect(withHeader({ name: "x-a" })).toBeNull();
        expect(withHeader(3)).toBeNull();
        expect(withHeader({ name: "x-a", value: "fine" })?.headers).toHaveLength(2);
        expect(parseKeyForm({ ...base, tapCheck: { ...tap, headers: undefined } })?.tapCheck).toBeNull();
    });
});

describe("one tap, one send", () => {
    it("runs a second call made while one is running not at all, and again once the first is over", async () => {
        let release: () => void = () => undefined;
        const run = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    release = resolve;
                })
        );
        const send = singleFlight(run);
        const first = send();
        void send();
        void send();
        expect(run).toHaveBeenCalledTimes(1);
        release();
        await first;
        const next = send();
        expect(run).toHaveBeenCalledTimes(2);
        release();
        await next;
    });

    it("lets the next call run when the first one failed, and passes what it was given", async () => {
        const run = vi.fn((_confirm?: boolean, _check?: boolean) => Promise.reject(new Error("no")));
        const send = singleFlight(run);
        await expect(send(true, true)).rejects.toThrow("no");
        await expect(send(false, true)).rejects.toThrow("no");
        expect(run).toHaveBeenNthCalledWith(1, true, true);
        expect(run).toHaveBeenCalledTimes(2);
    });
});

describe("closing the sheet while a check runs", () => {
    it("is not offered only while the check is running", () => {
        expect(cancelBlocked(true, true)).toBe(true);
        expect(cancelBlocked(true, false)).toBe(false);
        expect(cancelBlocked(false, true)).toBe(false);
        expect(cancelBlocked(false, false)).toBe(false);
    });
});
