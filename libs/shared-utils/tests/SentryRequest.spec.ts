/**
 * Errors, traces and logs carry a request's method, path and a few harmless headers, and nothing else about it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanSentryRequest, withoutConsoleLines, withoutPeople, withoutQueries } from "../src/SentryRequest";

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

// Anyone can send a header or words of any length: reading them must not hold up the server
const LONG = [
    ["slashes", "/".repeat(100_000)],
    ["dots", "a.".repeat(50_000)],
    ["schemes", "a://".repeat(25_000)],
    ["marks", "a/?".repeat(33_000)],
    ["named marks", "a?b".repeat(33_000)],
    ["double slashes", "//a".repeat(33_000)],
    ["escaped slashes", "\\/".repeat(50_000)],
    ["an escaped name with no end", "\\/\\/" + "a\\x41".repeat(20_000)],
    ["backslashes", "\\".repeat(100_000)],
    ["double slashes with escapes", "//\\a".repeat(25_000)],
] as const;

describe("addresses and long texts", () => {
    it.each([
        ["GET https://x.example.test/o'neil?token=QUERYSECRET", "GET https://x.example.test/o'neil"],
        ["a/b?token=QUERYSECRET", "a/b"],
        ["//user:PASSSECRET@x.example.test/a", "//x.example.test/a"],
        ["GET models?api_key=QUERYSECRET", "GET models"],
        ["models#access_token=QUERYSECRET", "models"],
        ["?next=/a&token=QUERYSECRET", ""],
        ["./a?token=QUERYSECRET", "./a"],
        ["#/room?token=QUERYSECRET", "#/room"],
        ['{"url":"/a?token=QUERYSECRET"}', '{"url":"/a"}'],
        ["https://user:PASSSECRET@x.example.test/a", "https://x.example.test/a"],
        ["could not reach redis://:PASSSECRET@cache:6379", "could not reach redis://cache:6379"],
        [
            "write to someone@example.test about https://x.example.test/a",
            "write to someone@example.test about https://x.example.test/a",
        ],
    ])("%s", (text, expected) => {
        expect(withoutQueries(text)).toBe(expected);
    });

    it("leaves a name and password out of an address field too", () => {
        const event = cleanSentryRequest({ request: { url: "https://user:PASSSECRET@x.example.test/a?b=1" } });
        expect(event.request.url).toBe("https://x.example.test/a");
    });

    it.each(LONG)("reads a long run of %s quickly", (_name, text) => {
        const started = performance.now();
        withoutQueries(text);
        expect(performance.now() - started).toBeLessThan(50);
    });

    it("masks a header before cutting it, so an email on the cut is not left in part", () => {
        const agent = "x ".repeat(245) + "sara@example.test";
        const event = cleanSentryRequest({ request: { headers: { "user-agent": agent } } });
        expect(event.request.headers).toEqual({ "user-agent": "x ".repeat(245) + "[email]" });
    });

    it("sends only the start of a long header", () => {
        const event = cleanSentryRequest({
            request: { headers: { "user-agent": "/".repeat(100_000), accept: "a".repeat(501) } },
        });
        expect(event.request.headers).toEqual({ "user-agent": "/".repeat(500), accept: "a".repeat(500) });
    });
});

describe("who a person is", () => {
    it.each([
        ["PUT /api/members/sara%40example.test/chatId", "PUT /api/members/[email]/chatId"],
        ["/api/members/sara.al+x@example.test", "/api/members/[email]"],
        [
            "/_matrix/client/v3/user/%40sara_example.test%3Achat.test/account_data",
            "/_matrix/client/v3/user/[chat id]/account_data",
        ],
        ["/profile/@sara_example.test:chat.test:8448/x", "/profile/[chat id]/x"],
        ["no such person: Sara@Example.Test.", "no such person: [email]."],
        [
            "node_modules/@sentry/node and @scope/pkg@1.2.3 at /_/global/maps/@/uni/world",
            "node_modules/@sentry/node and @scope/pkg@1.2.3 at /_/global/maps/@/uni/world",
        ],
        ["@sara_example.test:127.0.0.1 left", "[chat id] left"],
        ["@sara_example.test:[2001:db8::1]:8448", "[chat id]"],
        ["/user/%40sara_example.test%3A%5B2001%3Adb8%3A%3A1%5D/x", "/user/[chat id]/x"],
        ["@sara_example.test:localhost", "[chat id]"],
        ["/profile/%40sara%2Bx_example.test%3Achat.test", "/profile/[chat id]"],
        ["/api/members/sara%40%65xample.test/chatId", "/api/members/[email]/chatId"],
        ["/api/members/%73ara%40example%2Etest", "/api/members/[email]"],
        ["/a%41/b%20c", "/a%41/b%20c"],
        ["@o'neil_example.test:chat.test", "[chat id]"],
        ["/user/%40o%27neil_example.test%3Achat.test/x", "/user/[chat id]/x"],
        ["o'neil@example.test", "[email]"],
        ["zoë@example.test", "[email]"],
        ["sara@exämple.test", "[email]"],
        ["sara%40ex%C3%A4mple.test", "[email]"],
        ["@zoësara_example.test:chat.test", "[chat id]"],
        ["/api/members/sara%2540example.test", "/api/members/[email]"],
        ["/m/sara%2540ex%25C3%25A4mple.test/k", "/m/[email]/k"],
        ["/m/sara@مثال.موقع/k", "/m/[email]/k"],
        ["/m/sara%40%D9%85%D8%AB%D8%A7%D9%84.%D9%85%D9%88%D9%82%D8%B9/k", "/m/[email]/k"],
        ["/m/sara%2540example.%25D9%2585%25D9%2588/k", "/m/[email]/k"],
        ["/m/sara@उदाहरण.भारत/k", "/m/[email]/k"],
        ["@sara_example.test:مثال.موقع", "[chat id]"],
        ["/u/%40sara_example.test%3A%D9%85%D8%AB%D8%A7%D9%84.%D9%85%D9%88%D9%82%D8%B9/x", "/u/[chat id]/x"],
        ["/api/members/sara%2540%2565xample.test/chatId", "/api/members/[email]/chatId"],
        ["/m/sara%2540%2565xample.test/k", "/m/[email]/k"],
        ["/user/%2540sara_example.test%253Achat.test/x", "/user/[chat id]/x"],
        ["sara@example.test:443", "[email]"],
        ["/api/members/sara%40example.test:443/chatId", "/api/members/[email]/chatId"],
        ["failed for sara@example.test:retry", "failed for [email]"],
        ["/x%20%40sara.al_example.test%3Achat.test/y", "/[email]/y"],
        ["sara@example.test, @sara_example.test:chat.test", "[email], [chat id]"],
    ])("%s", (text, expected) => {
        expect(withoutPeople(text)).toBe(expected);
    });

    // An encoded letter takes three characters or more (six for an Arabic one), so a name can be long in an address
    const arabic = encodeURIComponent("سارة.عبدالرحمن.المنصوري");
    it.each([
        ["a plain name", "sara.".repeat(30) + "al@example.test", "[email]"],
        ["an encoded name", "/m/" + "sara%2B".repeat(30) + "%40example.test/x", "/m/[email]/x"],
        ["an Arabic name", `/m/${arabic}%40example.test:443/x`, "/m/[email]/x"],
        ["a name encoded twice", `/m/${encodeURIComponent(arabic)}%2540example.test`, "/m/[email]"],
        ["a long chat id", "/u/@" + "sara_".repeat(60) + "example.test:chat.test/x", "/u/[chat id]/x"],
    ])("masks all of %s", (_what, text, expected) => {
        expect(withoutPeople(text)).toBe(expected);
    });

    it("is masked in addresses too: the request, the trace's name, a span and a breadcrumb", () => {
        const address = "https://o.test/api/members/sara%40example.test/chatId";
        const event = cleanSentryRequest({
            request: { method: "PUT", url: address },
            transaction: "PUT /api/members/sara@example.test/chatId",
            sdkProcessingMetadata: { dynamicSamplingContext: { transaction: "PUT /api/members/sara@example.test" } },
            spans: [{ description: "GET /profile/@sara_example.test:chat.test", data: { "http.url": address } }],
            breadcrumbs: [{ category: "fetch", data: { url: address } }],
        });
        expect(JSON.stringify(event)).not.toMatch(/sara/i);
        expect(event.request.url).toBe("https://o.test/api/members/[email]/chatId");
    });

    it.each([
        "a",
        "a@",
        "@a:",
        "@a.",
        "a.",
        "a@a.",
        "@a:a.",
        ".%40",
        "@a:[",
        "%41",
        "@%2B",
        "%40%2B",
        "@%2540",
        "a@a.co",
        "%2B",
        "a%40a.co",
        "\\",
        "\\/",
        "\\x2f",
        "\\/\\/a",
    ])("reads a long run of %s quickly", (part) => {
        const text = part.repeat(Math.ceil(100_000 / part.length));
        const started = performance.now();
        withoutPeople(text);
        expect(performance.now() - started).toBeLessThan(250);
    });
});

describe("credentials and what was handed in", () => {
    it("takes out credentials under a name at any depth, a bearer token in words, and a kept body", () => {
        const event = cleanSentryRequest({
            message: "Orbit refused Bearer abcdefgh12345678",
            extra: { job: { config: [{ apiKey: "KEYSECRET", password: "PASSSECRET", body: "BODYSECRET" }] } },
            breadcrumbs: [
                { category: "fetch", data: { body: "BODYSECRET", requestBody: "BODYSECRET", status_code: 500 } },
            ],
        });
        expect(JSON.stringify(event)).not.toMatch(/abcdefgh12345678|KEYSECRET|PASSSECRET|BODYSECRET/);
        expect(event.breadcrumbs[0].data).toEqual({ status_code: 500 });
    });

    it("cleans a copy: a logged object is still the server's own", () => {
        const player = {
            email: "sara@example.test",
            url: "https://o.test/a?b=1",
            authorization: "Bearer abcdefgh12345678",
        };
        const before = structuredClone(player);
        const log = { message: "who", attributes: { "sentry.message.parameter.0": player } };
        const cleaned = cleanSentryRequest(log);
        expect(player).toEqual(before);
        expect(JSON.stringify(cleaned)).not.toMatch(/sara|abcdefgh12345678|b=1/);
    });
});

describe("a parameter name written in % codes", () => {
    it("is read as the plain one, in error text", () => {
        const value = "call /x?access%5Ftoken=ENCSECRET&page=2 failed";
        const event = cleanSentryRequest({ exception: { values: [{ type: "Error", value }] } });
        expect(event.exception.values[0].value).not.toContain("ENCSECRET");
    });

    it.each([
        "/x?password=ONE%26TWOSECRET",
        "/x?code=ONE%26authorization=Bearer TWOSECRET",
        '/x?code=ONE%26password="TWO SECRET"',
        "/x?%74oken=ONE%26session_uri%3Dh;sig=TWOSECRET",
        '/x?pass%77ord="TWO SECRET"',
        '/x?password="it\'s TWOSECRET"',
        '/x?pass%77ord="it\'s TWOSECRET"',
        'password="ONE\' token="TWOSECRET"',
    ])("a secret is read past an encoded &, and so is what follows it: %s", (value) => {
        const event = cleanSentryRequest({ exception: { values: [{ type: "Error", value }] } });
        expect(event.exception.values[0].value).not.toMatch(/TWO|SECRET/);
    });
});

describe("edge cases", () => {
    it("reads a String object wherever it is, and the Bearer scheme in any case", () => {
        const event = cleanSentryRequest({ extra: { said: [new String("bEARER abcdefgh12345678")] } });
        expect(JSON.stringify(event)).toBe('{"extra":{"said":["bEARER [Filtered]"]}}');
    });

    it("takes a name written against a chat id with it", () => {
        expect(withoutPeople("sara@localhost:443 and sara@192.0.2.1:443")).toBe("[chat id] and [chat id]");
    });

    it("cleans a copy of the trace name, not the one the SDK holds", () => {
        const metadata = { dynamicSamplingContext: { transaction: "GET /x?token=QUERYSECRET" } };
        const event = cleanSentryRequest({ sdkProcessingMetadata: metadata });
        expect(event.sdkProcessingMetadata.dynamicSamplingContext.transaction).toBe("GET /x");
        expect(metadata.dynamicSamplingContext.transaction).toBe("GET /x?token=QUERYSECRET");
    });
});

describe("stack frames, trace names and numbers", () => {
    it("takes people and a name and password out of a frame, and keeps its code", () => {
        const event = cleanSentryRequest({
            exception: {
                values: [
                    {
                        stacktrace: {
                            frames: [
                                {
                                    filename: "https://sara:PASSSECRET@cdn.example.test/node_modules/@sentry/node/x.js",
                                    context_line: 'send("sara@example.test", a ? b : c)',
                                    pre_context: ["// for sara@example.test"],
                                },
                            ],
                        },
                    },
                ],
            },
        });
        expect(event.exception.values[0].stacktrace.frames[0]).toEqual({
            filename: "https://cdn.example.test/node_modules/@sentry/node/x.js",
            context_line: 'send("[email]", a ? b : c)',
            pre_context: ["// for [email]"],
        });
    });

    it("keeps the module name of a package's frame, which Sentry groups errors by", () => {
        const frames = [
            {
                filename: "/app/node_modules/@prisma/client/runtime/library.js",
                module: "@prisma.client.runtime:library",
            },
            { filename: "/app/node_modules/@sentry/node/build/x.mjs", module: "@sentry.node.build:x" },
            { filename: "/app/srv/index.ts", module: "srv.sara@example.test:index.ts" },
        ];
        const event = cleanSentryRequest({ exception: { values: [{ stacktrace: { frames } }] } });
        expect(event.exception.values[0].stacktrace.frames.map((frame) => frame.module)).toEqual([
            "@prisma.client.runtime:library",
            "@sentry.node.build:x",
            "[email]:index.ts",
        ]);
    });

    it.each([
        String.raw`https:\/\/user:SECRET@host.example.test/a`,
        String.raw`https:\\/\\/user:SECRET@host.example.test/a`,
        String.raw`https:\u002f\u002Fuser:SECRET@host.example.test/a`,
        String.raw`https:\\u002f\\u002fuser:SECRET@host.example.test/a`,
        String.raw`https:\x2f\x2fuser:SECRET@host.example.test/a`,
        String.raw`https:/\/user:SECRET@host.example.test/a`,
        String.raw`https:\/\/user:SE\u0043RET@host.example.test/a`,
        String.raw`https://user:SE\x43RET\u0040host.example.test/a`,
        String.raw`https:\/\/user:SE\$RET@host.example.test/a`,
        String.raw`https://user:SE\nRET@host.example.test/a`,
        String.raw`https:\/\/user:SE\\nRET@host.example.test/a`,
    ])("takes a name and password out of an address written as %s", (address) => {
        const frames = [{ context_line: `"${address}"` }];
        const event = cleanSentryRequest({ exception: { values: [{ stacktrace: { frames } }] } });
        expect(event.exception.values[0].stacktrace.frames[0].context_line).toBe('"https://host.example.test/a"');
    });

    it("keeps the escapes of the rest of the text, so a token beside the address is still found whole", () => {
        const message = String.raw`{"url":"https:\/\/user:SECRET@host.example.test\/a","token":"ab\"cdSECRET","at":"C:\new"}`;
        expect(cleanSentryRequest({ message }).message).toBe(
            String.raw`{"url":"https://host.example.test/a","token":"[Filtered]","at":"C:\new"}`
        );
    });

    it("leaves escapes as they were written where there is no name and password", () => {
        const context_line = String.raw`split(/\r?\n/) in C:\app\index.js, then "\/health\u0040"`;
        const event = cleanSentryRequest({ exception: { values: [{ stacktrace: { frames: [{ context_line }] } }] } });
        expect(event.exception.values[0].stacktrace.frames[0].context_line).toBe(context_line);
    });

    it.each([
        ["@sara_example.test:chat.test", "[chat id]"],
        ["https://user:secret@host.example.test/x", "https://host.example.test/x"],
    ])("cleans a module that does not name the frame's file: %s", (module, sent) => {
        const frames = [{ filename: "/app/srv/index.js", module }];
        const event = cleanSentryRequest({ exception: { values: [{ stacktrace: { frames } }] } });
        expect(event.exception.values[0].stacktrace.frames[0].module).toBe(sent);
    });

    it("takes a token out of the trace's name in the envelope", () => {
        const event = cleanSentryRequest({
            sdkProcessingMetadata: { dynamicSamplingContext: { transaction: "call Bearer abcdefgh12345678" } },
        });
        expect(event.sdkProcessingMetadata.dynamicSamplingContext.transaction).toBe("call Bearer [Filtered]");
    });

    it("takes a token that follows a cut query out of the trace's name", () => {
        const event = cleanSentryRequest({
            sdkProcessingMetadata: {
                dynamicSamplingContext: { transaction: "GET /x?authorization=Bearer abcdefgh12345678" },
            },
        });
        expect(event.sdkProcessingMetadata.dynamicSamplingContext.transaction).toBe("GET /x [Filtered]");
    });

    it("filters a number that is a password, and keeps token counts", () => {
        const event = cleanSentryRequest({
            extra: { password: 12345678, token: 87654321, input_tokens: 5, tokenCount: 7, secret: false },
        });
        expect(event.extra).toEqual({
            password: "[Filtered]",
            token: "[Filtered]",
            input_tokens: 5,
            tokenCount: 7,
            secret: false,
        });
    });
});

describe("withoutConsoleLines", () => {
    it("drops console lines and keeps every other breadcrumb", () => {
        const request = { category: "http", data: { method: "GET" } };
        expect(withoutConsoleLines({ category: "console", message: "a token" })).toBeNull();
        expect(withoutConsoleLines(request)).toBe(request);
        expect(withoutConsoleLines({})).toEqual({});
    });
});

describe("every Sentry setup in the repository", () => {
    const read = (file: string) => readFileSync(path.join(__dirname, "../../..", file), "utf8");

    it.each([
        "play/src/server.ts",
        "back/src/server.ts",
        "map-storage/src/index.ts",
        "uploader/server.ts",
        "discord-bot/src/instrument.ts",
    ])("%s cleans errors and traces and never reads a request body", (file) => {
        const source = read(file);
        expect(source).toContain("beforeSend: cleanSentryRequest,");
        expect(source).toContain("beforeSendTransaction: cleanSentryRequest,");
        expect(source).toContain('Sentry.httpIntegration({ maxIncomingRequestBodySize: "none" })');
        // A second beforeSend at init would replace the cleaning, so it has to call it
        if (source.includes("keepAllowlisted")) {
            expect(source).toContain("beforeSend: (event) => keepAllowlisted(cleanSentryRequest(event))");
        }
    });

    // bots also cuts a model provider's words (bots/utils/sanitizedError.ts)
    it("the bot server cleans errors, traces and logs and never reads a request body", () => {
        const source = read("bots/server/instrument.ts");
        for (const hook of ["beforeSend", "beforeSendTransaction", "beforeSendLog"]) {
            expect(source).toContain(`${hook}: (`);
        }
        expect(source.match(/withoutProviderWords\(cleanSentryRequest\(/g)).toHaveLength(3);
        // It may also leave some requests out altogether (a device's spoken turn), never read a body
        expect(source).toMatch(/Sentry\.httpIntegration\(\{ maxIncomingRequestBodySize: "none"(?:,| \}\))/);
    });

    it("the browser cleans errors, traces and spans", () => {
        const source = read("play/src/front/Components/App.svelte");
        for (const hook of ["beforeSend", "beforeSendTransaction", "beforeSendSpan"]) {
            expect(source).toContain(`${hook}: cleanSentryRequest,`);
        }
    });

    // bots has its own rule, which also drops console lines (bots/utils/sentryBreadcrumbs.ts)
    it.each([
        "play/src/server.ts",
        "back/src/server.ts",
        "map-storage/src/index.ts",
        "uploader/server.ts",
        "discord-bot/src/instrument.ts",
        "play/src/front/Components/App.svelte",
    ])("%s keeps no console lines for its reports", (file) => {
        expect(read(file)).toContain("beforeBreadcrumb: withoutConsoleLines,");
    });

    it("discord-bot's copies are the same files", () => {
        expect(read("discord-bot/src/sentryRequest.ts")).toBe(read("libs/shared-utils/src/SentryRequest.ts"));
        expect(read("discord-bot/src/Sentry/withoutCredentials.ts")).toBe(
            read("libs/shared-utils/src/Sentry/withoutCredentials.ts")
        );
    });

    it("both uploader images take both files", () => {
        for (const file of ["uploader/Dockerfile", "uploader/Dockerfile.universe"]) {
            expect(read(file)).toContain("COPY libs/shared-utils/src/SentryRequest.ts ");
            expect(read(file)).toContain("COPY libs/shared-utils/src/Sentry/withoutCredentials.ts ");
        }
    });
});
