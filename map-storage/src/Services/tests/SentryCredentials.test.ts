import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import * as Sentry from "@sentry/node";
import { describe, expect, it, vi } from "vitest";
import { withoutCredentials } from "@workadventure/shared-utils/src/Sentry/withoutCredentials";

vi.mock("../../Enum/EnvironmentVariable", () => ({
    ENV_VARS: { ENABLE_BEARER_AUTHENTICATION: true, AUTHENTICATION_TOKEN: "configured-secret-value" },
}));

const SECRETS = ["HEADERSECRET", "QUERYSECRET", "COOKIESECRET", "BODYSECRET", "PROTOCOLSECRET"];

describe("what Sentry is sent", () => {
    it("holds no header, cookie, body or address credential of the request an error happened in", async () => {
        const sent: string[] = [];
        const keep = <E extends object>(event: E): E | null => {
            const clean = withoutCredentials(event) as E & { sdkProcessingMetadata?: unknown };
            delete clean.sdkProcessingMetadata;
            sent.push(JSON.stringify(clean));
            return null;
        };
        Sentry.init({
            dsn: "http://key@127.0.0.1:9/1",
            tracesSampleRate: 1,
            beforeSend: keep,
            beforeSendTransaction: keep,
        });
        const { default: express } = await import("express");
        const app = express();
        app.use(express.json());
        app.post("/files", (req, res) => {
            Sentry.captureException(new Error(`upload failed for ${req.originalUrl}`));
            res.send("ok");
        });
        const server = app.listen(0);
        try {
            const { port } = server.address() as AddressInfo;
            await fetch(`http://127.0.0.1:${port}/files?token=QUERYSECRET&page=2`, {
                method: "POST",
                headers: {
                    authorization: "Bearer HEADERSECRET",
                    cookie: "session=COOKIESECRET",
                    "content-type": "application/json",
                    "x-api-key": "HEADERSECRET",
                    "sec-websocket-protocol": "PROTOCOLSECRET",
                },
                body: JSON.stringify({ accessToken: "BODYSECRET", name: "a map" }),
            });
            await Sentry.flush(2000);
        } finally {
            server.close();
            await Sentry.close(1000);
        }

        const all = sent.join("\n");
        // The error and its trace were both built, so there is something to look through
        expect(sent.length).toBeGreaterThanOrEqual(2);
        for (const secret of SECRETS) expect(all).not.toContain(secret);
        expect(all).toContain("page=2");
        expect(all).toContain("upload failed");
    });

    it("is a cleaned copy: what the server is still using is left as it was", () => {
        const body: Record<string, unknown> = { accessToken: "BODYSECRET", note: "?code=ONETIME", at: new Date(0) };
        body.self = body;
        const event = {
            request: { data: body, url: "https://maps.example/back#access_token=FRAGMENTSECRET&page=2" },
        };

        const clean = withoutCredentials(event);

        expect(body.accessToken).toBe("BODYSECRET");
        expect(body.note).toBe("?code=ONETIME");
        expect(clean.request.data).not.toBe(body);
        expect(clean.request.data.self).toBe(clean.request.data);
        expect(clean.request.data.at).toBe("1970-01-01T00:00:00.000Z");
        expect(clean.request.data.accessToken).toBe("[Filtered]");
        expect(clean.request.url).toBe("https://maps.example/back#access_token=[Filtered]&page=2");
    });

    it("takes out all of an encoded session address, and keeps the report when one value cannot be written out", () => {
        const event = {
            url: "/back?session_uri=https%3A%2F%2Fh%2Fs%3Fid%3DONEPART%26k%3DOTHERPART&layer=code",
            extra: {
                broken: {
                    toJSON: () => {
                        throw new Error("no");
                    },
                },
                note: "kept",
            },
        };

        const clean = withoutCredentials(event);

        expect(clean.url).toBe("/back?session_uri=[Filtered]&layer=code");
        expect(clean.extra).toEqual({ broken: "[could not be read]", note: "kept" });
    });

    it("keeps what is in a value that writes itself out as itself, without its credentials", () => {
        const own: Record<string, unknown> = { note: "kept", accessToken: "OWNSECRET" };
        own.toJSON = () => own;

        const clean = withoutCredentials({ extra: { own } });

        expect(JSON.parse(JSON.stringify(clean.extra.own))).toEqual({ note: "kept", accessToken: "[Filtered]" });
        expect(own.accessToken).toBe("OWNSECRET");
    });

    it("reads a String object as text, and the Bearer scheme in any case", () => {
        const event = { extra: { said: new String("refused bearer abcdefgh12345678") } };
        expect(withoutCredentials(event).extra.said).toBe("refused bearer [Filtered]");
    });

    it("filters a number under a secret name unless the name counts tokens", () => {
        const event = { extra: { password: 12345678, apiToken: 42, input_tokens: 900, tokenCount: 7 } };
        expect(withoutCredentials(event).extra).toEqual({
            password: "[Filtered]",
            apiToken: "[Filtered]",
            input_tokens: 900,
            tokenCount: 7,
        });
    });

    it("reads a parameter name written in % codes as the plain one", () => {
        const message = [
            "/x?access%5Ftoken=ENCSECRET&page=2",
            "/x?%74oken=ENCSECRET",
            "next=/y?client%5Fsecret=ENCSECRET",
            "a?n=1%26api%2Dkey%3DENCSECRET%26page%3D2",
            "/x?page%5Fsize=20",
        ].join(" ");
        const clean = withoutCredentials({ message }).message;
        expect(clean).not.toContain("ENCSECRET");
        expect(clean).toContain("&page=2");
        expect(clean).toContain("%26page%3D2");
        expect(clean).toContain("page%5Fsize=20");
        const started = Date.now();
        withoutCredentials({ a: "?a%41=".repeat(20_000), b: "%26".repeat(30_000), c: "?token%5F=x&".repeat(10_000) });
        expect(Date.now() - started).toBeLessThan(2_000);
    });

    it.each([
        ["/x?session%5Furi=https%3A%2F%2Fh%2Fs%3Fa%3D1%26sig%3DENCSECRET&b=2", "/x?session%5Furi=[Filtered]&b=2"],
        ["/x?user[access%5Ftoken]=ENCSECRET", "/x?user[access%5Ftoken]=[Filtered]"],
        ["/x?password=ONE%26TWOSECRET&b=2", "/x?password=[Filtered]&b=2"],
        ["/x?access%5Ftoken=ONE%26a%3DTWOSECRET", "/x?access%5Ftoken=[Filtered]"],
        ["n=%2Fx%3Ftoken%3DONE%26TWOSECRET%26page%3D2", "n=%2Fx%3Ftoken%3D[Filtered]%26page%3D2"],
        ["/x?code=ONE%26authorization=Bearer TWOSECRET end", "/x?code=[Filtered] [Filtered] end"],
        ['/x?code=ONE%26password="TWO SECRET" end', '/x?code=[Filtered]"[Filtered]" end'],
        ["/x?%74oken=ONE%26session_uri%3Dh;sig=TWOSECRET&b=2", "/x?%74oken=[Filtered]&b=2"],
        ["/x?%74oken=ONE%26session%5Furi=h;sig=TWOSECRET&b=2", "/x?%74oken=[Filtered]&b=2"],
        ['/x?pass%77ord="TWO SECRET"&b=2', '/x?pass%77ord="[Filtered]"&b=2'],
        ["/x?%74oken='TWOSECRET' end", "/x?%74oken='[Filtered]' end"],
        ['/x?%74oken=ONE%26pass%77ord="TWO SECRET" end', '/x?%74oken=[Filtered]"[Filtered]" end'],
        ['n=%2Fx%3Ftoken%3D"TWO SECRET" end', 'n=%2Fx%3Ftoken%3D"[Filtered]" end'],
        [`/x?token="ONE&pass%77ord='TWO SECRET'" end`, `/x?token="[Filtered]" end`],
        [String.raw`/x?pass%77ord=\"TWOSECRET\"`, String.raw`/x?pass%77ord=\"[Filtered]\"`],
        ['/x?password="it\'s secret"&b=2', '/x?password="[Filtered]"&b=2'],
        ["/x?password='say \"hi\" secret'&b=2", "/x?password='[Filtered]'&b=2"],
        ['/x?pass%77ord="it\'s secret"&b=2', '/x?pass%77ord="[Filtered]"&b=2'],
        ["/x?pass%77ord='say \"hi\" secret'&b=2", "/x?pass%77ord='[Filtered]'&b=2"],
        ['password="ONE\' token="TWOSECRET" end', 'password="[Filtered]" end'],
        ['/x?pass%77ord="ONE\' token="TWOSECRET" end', '/x?pass%77ord="[Filtered]" end'],
        ["/x?pass%77ord='a\" token=/x?code='TWOSECRET b'", "/x?pass%77ord='[Filtered]'"],
        ["token='a\" user=/x?code='TWOSECRET b'", "token='[Filtered]'"],
        ["password=\"it's a secr", 'password="[Filtered]'],
        ["/x?pass%77ord=\"it's a secr", '/x?pass%77ord="[Filtered]'],
        ["/x?user[access_token]=ENCSECRET", "/x?user[access_token]=[Filtered]"],
        [String.raw`{"password":"a?x%5Ftoken=b\"ENCSECRET"}`, '{"password":"[Filtered]"}'],
        [String.raw`{"password":"a?token=b\"ENCSECRET"}`, '{"password":"[Filtered]"}'],
        ['{"password":12345678,"page":2}', '{"password":[Filtered],"page":2}'],
        [String.raw`{\"api_key\": -12.5e3}`, String.raw`{\"api_key\": [Filtered]}`],
        ['{"input_tokens":900,"tokenCount":7}', '{"input_tokens":900,"tokenCount":7}'],
        ["Authorization: Basic dXNlcjpwYXNz", "Authorization: [Filtered]"],
        ['Authorization: Digest username="u", response="SECRET"', "Authorization: [Filtered]"],
        ["authorization: abcdef0123456789 end", "authorization: [Filtered] end"],
        ["authorization: Bearer abcdefgh12345678 end", "authorization: Bearer [Filtered] end"],
        ["cookie: session=COOKIESECRET; other=TWO", "cookie: [Filtered]"],
        ["Set-Cookie: sid=COOKIESECRET", "Set-Cookie: [Filtered]"],
        ["Authorization: Bot BOTSECRET.Cl2FMQ.Zn", "Authorization: [Filtered]"],
        ["authorization: AWS4-HMAC-SHA256 Credential=ID/x, Signature=SIGSECRET", "authorization: [Filtered]"],
        ['cookie: a=1; sid="COOKIESECRET"; b=2', "cookie: [Filtered]"],
        ["the cookie: not found", "the cookie: not found"],
    ])("leaves nothing of the secret in %s", (message, expected) => {
        expect(withoutCredentials({ message }).message).toBe(expected);
    });

    it("is what the uploader sends through, and what its images are built with", () => {
        const read = (path: string) => readFileSync(resolve(__dirname, "../../../../", path), "utf8");
        expect(read("uploader/server.ts")).toContain("beforeSend: cleanSentryRequest");
        expect(read("libs/shared-utils/src/SentryRequest.ts")).toContain('from "./Sentry/withoutCredentials"');
        for (const image of ["uploader/Dockerfile", "uploader/Dockerfile.universe"]) {
            expect(read(image)).toContain("COPY libs/shared-utils/src/Sentry/withoutCredentials.ts");
        }
    });
});

describe("the log of a bearer sign-in", () => {
    it("never prints the token", async () => {
        const lines: unknown[][] = [];
        const spy = vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => void lines.push(args));
        const { passportStrategies } = await import("../Authentication");
        const strategy = passportStrategies[0] as unknown as {
            _verify: (request: unknown, token: string, done: () => void) => void;
        };
        strategy._verify({ headers: {}, hostname: "maps.example" }, "TOKEN-THAT-MUST-NOT-PRINT", () => undefined);
        spy.mockRestore();

        expect(lines.length).toBe(1);
        expect(JSON.stringify(lines)).not.toContain("TOKEN-THAT-MUST-NOT-PRINT");
    });

    it("catches the other ways a credential is written, without stalling on a very long line", () => {
        const event = {
            message: [
                "authorization: 'BARESECRET'",
                JSON.stringify(JSON.stringify({ token: "ESCAPEDSECRET" })),
                "next=%2Fx%3Ftoken%3DENCODEDSECRET%26page%3D2",
            ].join(" "),
        };
        const clean = withoutCredentials(event).message;
        for (const secret of ["BARESECRET", "ESCAPEDSECRET", "ENCODEDSECRET"]) expect(clean).not.toContain(secret);
        expect(clean).toContain("page%3D2");
        const started = Date.now();
        withoutCredentials({ a: "a".repeat(100_000), b: "token".repeat(20_000), c: '"token'.repeat(2_000) });
        expect(Date.now() - started).toBeLessThan(2_000);
    });
});
