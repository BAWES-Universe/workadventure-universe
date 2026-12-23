/**
 * Errors, traces and logs carry a request's method, path and a few harmless headers, and nothing else about it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanSentryRequest, withoutQueries } from "../src/SentryRequest";

const HEADERS = {
    authorization: "Bearer AUTHSECRET",
    cookie: "ph_x=COOKIESECRET%40mail; cf_clearance=CFSECRET",
    "x-forwarded-for": "203.0.113.71",
    "x-real-ip": "203.0.113.72",
    "cf-connecting-ip": "203.0.113.73",
    forwarded: "for=203.0.113.74",
    "true-client-ip": "203.0.113.75",
    "x-hub-signature-256": "sha256=HUBSECRET",
    referer: "https://x.example.test/p?token=REFSECRET",
    "content-type": "application/json",
    "User-Agent": "proof-agent",
};
const PRIVATE = /SECRET|203\.0\.113\./;

/** Every header as its own attribute, and every cookie as its own, the way the SDK writes them. */
const attributes = () => ({
    ...Object.fromEntries(
        Object.entries(HEADERS).map(([name, value]) => [`http.request.header.${name.replace(/-/g, "_")}`, value])
    ),
    "http.request.header.cookie.ph_x": "COOKIESECRET@mail",
    "http.request.header.cookie.cf_clearance": "CFSECRET",
    "http.response.header.set_cookie.sid": "COOKIESECRET",
    "http.request.body.data": '{"message":"BODYSECRET"}',
    "http.client_ip": "203.0.113.71",
    "client.address": "203.0.113.71",
    "net.peer.ip": "203.0.113.71",
    "user.ip_address": "203.0.113.71",
    "url.query": "token=QUERYSECRET",
    "http.query": "?token=QUERYSECRET",
    "url.full": "https://play.example.test/x?token=QUERYSECRET",
    "http.url": "https://play.example.test/x#token=QUERYSECRET",
    "http.target": "/x?token=QUERYSECRET",
});

describe("cleanSentryRequest", () => {
    it("keeps the method, the path and a few headers", () => {
        const event = cleanSentryRequest({
            request: {
                method: "POST",
                url: "https://play.example.test/api/x?token=QUERYSECRET",
                query_string: "token=QUERYSECRET",
                data: '{"message":"BODYSECRET"}',
                cookies: { ph_x: "COOKIESECRET" },
                headers: { ...HEADERS },
            },
            user: { id: "u1", ip_address: "203.0.113.71" },
        });
        expect(event.request).toEqual({
            method: "POST",
            url: "https://play.example.test/api/x",
            headers: { "content-type": "application/json", "User-Agent": "proof-agent" },
        });
        expect(event.user).toEqual({ id: "u1" });
    });

    it("cleans a trace: header and cookie attributes, outgoing calls, breadcrumbs, names", () => {
        const headers = { ...HEADERS };
        const event = cleanSentryRequest({
            transaction: "GET /api/x?token=QUERYSECRET",
            contexts: { trace: { data: attributes() }, response: { headers } },
            spans: [{ description: "GET https://api.example.test/v1?token=QUERYSECRET", data: attributes() }],
            breadcrumbs: [{ data: { from: "/a?token=QUERYSECRET", to: "/b#token=QUERYSECRET" } }],
            sdkProcessingMetadata: { dynamicSamplingContext: { transaction: "GET /api/x?token=QUERYSECRET" } },
        });
        expect(JSON.stringify(event)).not.toMatch(PRIVATE);
        expect(event.transaction).toBe("GET /api/x");
        expect(event.spans[0].description).toBe("GET https://api.example.test/v1");
        expect(event.breadcrumbs[0].data).toEqual({ from: "/a", to: "/b" });
        // The headers object it was given may still be the request's own
        expect(headers).toEqual(HEADERS);
    });

    it("cleans a log, also when its message is a String object", () => {
        const log = cleanSentryRequest({
            level: "warn",
            // eslint-disable-next-line no-new-wrappers
            message: new String("could not reach https://api.example.test/v1?key=QUERYSECRET") as string,
            attributes: { "http.request.header.authorization": "AUTHSECRET" },
        });
        expect(String(log.message)).toBe("could not reach https://api.example.test/v1");
        expect(log.attributes).toEqual({});
    });

    it("keeps the error's words, its stack and its route", () => {
        const stacktrace = { frames: [{ filename: "app:///x.js?abc", context_line: "fetch('/a?b=1')" }] };
        const event = cleanSentryRequest({
            transaction: "POST /api/bots/:id",
            exception: {
                values: [{ value: "Is the key set? fetch failed for /v1/models?key=QUERYSECRET", stacktrace }],
            },
        });
        expect(event.exception.values[0].value).toBe("Is the key set? fetch failed for /v1/models");
        expect(event.exception.values[0].stacktrace).toEqual(stacktrace);
        expect(event.transaction).toBe("POST /api/bots/:id");
        expect(withoutQueries("either/or? see SELECT ? FROM t")).toBe("either/or? see SELECT ? FROM t");
    });
});

describe("every Sentry setup in the repository", () => {
    const read = (file: string) => readFileSync(path.join(__dirname, "../../..", file), "utf8");

    it.each([
        "play/src/server.ts",
        "back/src/server.ts",
        "map-storage/src/index.ts",
        "uploader/server.ts",
        "bots/server/instrument.ts",
        "discord-bot/src/instrument.ts",
    ])("%s cleans errors and traces and never reads a request body", (file) => {
        const source = read(file);
        expect(source).toContain("beforeSend: cleanSentryRequest,");
        expect(source).toContain("beforeSendTransaction: cleanSentryRequest,");
        expect(source).toContain('Sentry.httpIntegration({ maxIncomingRequestBodySize: "none" })');
    });

    it("the browser cleans errors, traces and spans", () => {
        const source = read("play/src/front/Components/App.svelte");
        for (const hook of ["beforeSend", "beforeSendTransaction", "beforeSendSpan"]) {
            expect(source).toContain(`${hook}: cleanSentryRequest,`);
        }
    });

    it("discord-bot's copy is the same file", () => {
        expect(read("discord-bot/src/sentryRequest.ts")).toBe(read("libs/shared-utils/src/SentryRequest.ts"));
    });
});
