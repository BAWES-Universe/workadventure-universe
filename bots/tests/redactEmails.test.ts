import { format, inspect } from "util";
import { describe, expect, it } from "vitest";
import * as Sentry from "@sentry/node";
import { installEmailRedaction, withoutEmails, withoutEmailsDeep } from "../server/redactEmails";
import { logWithoutCredentials, reportWithoutCredentials } from "../server/sentryLogs";

describe("what the bot server writes down", () => {
    it("holds no email, and leaves chat ids, package names and clean objects as they were", () => {
        expect(withoutEmails("user sam@example.com left")).toBe("user [email] left");
        expect(withoutEmails("@sam:matrix.example.org uses pkg@1.2.3")).toBe("@sam:matrix.example.org uses pkg@1.2.3");
        const clean = { a: 1 };
        expect(withoutEmails(clean)).toBe(clean);
        expect(String(withoutEmails({ by: ["sam@example.com"] }))).not.toContain("@");
        expect(String(withoutEmails(new Error("no account for sam@example.com")))).not.toContain("sam@");
    });

    it("takes out an address whose first part is in quotes, however the quotes are written", () => {
        expect(withoutEmails('GET http://maps.example/"sam"@example.com/a.tmj')).toBe("GET http://maps.example/[email]/a.tmj");
        expect(withoutEmails('to "sam smith"@example.com now')).toBe("to [email] now");
        expect(withoutEmails(JSON.stringify({ to: '"sam"@example.com' }))).not.toContain("sam");
        expect(String(withoutEmails({ to: '"sam"@example.com' }))).not.toContain("sam");
        for (const left of ['"name": "pkg"', 'say "hi" @sam:matrix.example.org', 'install "pkg"@1.2.3']) expect(withoutEmails(left)).toBe(left);
    });

    it("keeps the errors an AggregateError holds, with the addresses taken out of them", () => {
        for (const message of ["no account for sam@example.com", "all of them failed"]) {
            // ES2021, which the bot server runs but does not type
            const Aggregate = (globalThis as unknown as { AggregateError: new (errors: Error[], message: string) => Error & { errors: Error[] } }).AggregateError;
            const both = new Aggregate([new Error("connection refused"), new Error("unknown user sam@example.com")], message);
            const printed = inspect(withoutEmails(both));
            expect(printed).toContain("connection refused");
            expect(printed).toContain("unknown user [email]");
            expect(printed).not.toContain("sam@");
            expect(both.errors[1].message).toBe("unknown user sam@example.com");
        }
    });

    it("takes out an address with an encoded domain, or one encoded more than once", () => {
        for (const written of [
            "sam%40%65xample.com",
            "sam%2540example.com",
            "sam%252540example%252Ecom",
            "sam%40example%2Ecom",
            "sam%40%65%78%61%6D%70%6C%65.%63%6F%6D",
            "sam@%D9%85%D8%AB%D8%A7%D9%84.%D9%85%D8%B5%D8%B1",
        ])
            expect(withoutEmails(`GET /u?e=${written}&x=1`), written).toBe("GET /u?e=[email]&x=1");
        for (const left of ["@sam:matrix.example.org", "pkg@1.2.3", "pkg%401.2.3", "50%2540 off", "a@%2E%2E%2E%2E"])
            expect(withoutEmails(left)).toBe(left);
    });

    it("takes out an address whose letters are written with marks", () => {
        for (const address of [
            "sam@example.\u092d\u093e\u0930\u0924",
            "sam@exa\u0308mple.com",
            "zoe\u0308@example.com",
            "sam@\u0926\u0941\u0928\u093f\u092f\u093e.example",
        ]) {
            expect(withoutEmails(`mapUrl https://maps.example/?u=${address} read`)).toBe("mapUrl https://maps.example/?u=[email] read");
        }
        expect(withoutEmails("package@1.2.3 and @sam:matrix.example.org stay")).toBe("package@1.2.3 and @sam:matrix.example.org stay");
    });

    it("reads a long line of encoded pieces once through", () => {
        const long = ["a@" + "%2E".repeat(20_000), "a@" + "%2525".repeat(20_000), "a@" + "b%2E".repeat(20_000)];
        const started = Date.now();
        for (const line of long) withoutEmails(line);
        expect(Date.now() - started).toBeLessThan(2_000);
    });

    it("writes out no more of an object than console would, address or not", () => {
        const error = { to: "sam@example.com", config: { request: { auth: { key: "DEEPSECRET" } } } };
        const printed = String(withoutEmails(error));
        expect(printed).not.toContain("sam@");
        expect(printed).not.toContain("DEEPSECRET");
    });

    it("takes an address out of an encoded link, another alphabet, and however deep it sits, in a copy", () => {
        expect(withoutEmails("/u?e=sam%40example.com")).not.toContain("example.com");
        expect(withoutEmails("سارة@مثال.مصر")).toBe("[email]");
        const deep = { a: { b: { c: { d: { e: { f: Array.from({ length: 150 }, () => "sam@example.com") } } } } } };
        expect(JSON.stringify(withoutEmailsDeep(deep))).not.toContain("sam@");
        expect(deep.a.b.c.d.e.f[149]).toBe("sam@example.com");
        const report = {
            message: "no account for sam@example.com",
            exception: { values: [{ value: "sam@example.com" }] },
        };
        expect(JSON.stringify(reportWithoutCredentials(report))).not.toContain("sam@");
        expect(JSON.stringify(logWithoutCredentials({ level: "warn", message: "for sam@example.com" }))).not.toContain(
            "sam@"
        );
    });

    it("cleans every line the console writes", () => {
        const lines: unknown[][] = [];
        const keep = (...args: unknown[]) => void lines.push(args);
        const fake = { log: keep, info: keep, warn: keep, error: keep, debug: keep } as unknown as Console;
        installEmailRedaction(fake);
        fake.log("for sam@example.com", 7);
        fake.error("failed", ["sam@example.com"]);
        expect(JSON.stringify(lines)).not.toContain("sam@");
    });

    it("keeps an error an error, with its stack, when it takes an address out of it", () => {
        const lines: unknown[][] = [];
        const keep = (...args: unknown[]) => void lines.push(args);
        const fake = { log: keep, info: keep, warn: keep, error: keep, debug: keep } as unknown as Console;
        installEmailRedaction(fake);
        const thrown = Object.assign(new Error("OpenAI API error: 400 no account for sam@example.com"), {
            status: 400,
            to: "sam@example.com",
        });
        fake.error("Generate error:", thrown);
        const written = lines[0][1] as Error & { status: number; to: string };
        expect(written).toBeInstanceOf(Error);
        expect(written.message).toBe("OpenAI API error: 400 no account for [email]");
        expect(written.stack).toContain("redactEmails.test");
        expect(written.status).toBe(400);
        expect(inspect(written)).not.toContain("sam@");
        expect(thrown.message).toContain("sam@example.com");
    });

    it("never throws for an error that names itself, or whose parts are not text, and leaves no address deep in one", () => {
        const itself = new Error("no account for sam@example.com") as Error & { error?: unknown; response?: unknown };
        itself.error = itself;
        itself.response = { config: { data: { inner: { to: "sam@example.com" } } } };
        const cause = Object.assign(new Error("sam@example.com is away"), { cause: itself });
        Object.assign(itself, { cause });
        const clean = withoutEmails(itself) as typeof itself;
        expect(clean).toBeInstanceOf(Error);
        expect(clean.error).toBe(clean);
        expect(inspect(clean, { depth: 20 })).not.toContain("sam@");

        const odd = Object.assign(new Error("odd"), { message: null, stack: ["sam@example.com"], to: "sam@example.com" });
        expect(inspect(withoutEmails(odd))).not.toContain("sam@");
    });

    it("never throws for an error carrying a very deep value or a very long chain of causes", () => {
        let deep: unknown = { at: "sam@example.com" };
        let causes = new Error("sam@example.com");
        for (let level = 0; level < 20_000; level++) {
            deep = { next: deep };
            causes = Object.assign(new Error("sam@example.com"), { cause: causes });
        }
        for (const error of [Object.assign(new Error("for sam@example.com"), { deep }), causes]) {
            const clean = withoutEmails(error) as Error;
            expect(clean.message).not.toContain("sam@");
            // What is past the limit is left out, not handed on as it was
            expect(inspect(clean, { depth: Infinity })).not.toContain("sam@");
        }
        expect(JSON.stringify(withoutEmailsDeep(deep))).toContain("[too deep]");
    });

    it("finds an address a %j or %o line would write out from deep inside an object", () => {
        const lines: unknown[][] = [];
        const keep = (...args: unknown[]) => void lines.push(args);
        const fake = { log: keep, info: keep, warn: keep, error: keep, debug: keep } as unknown as Console;
        installEmailRedaction(fake);
        const deep = { a: { b: { c: { d: "sam@example.com" } } } };
        fake.log("answer %j", deep);
        fake.warn("answer %o", deep, "from sam@example.com");
        expect(lines).toHaveLength(2);
        expect(JSON.stringify(lines)).not.toContain("sam@");
        expect(String(lines[0][0])).toBe('answer {"a":{"b":{"c":{"d":"[email]"}}}}');
    });

    it("writes out no more of an object on a %s line than console would", () => {
        const lines: unknown[][] = [];
        const keep = (...args: unknown[]) => void lines.push(args);
        const fake = { log: keep, info: keep, warn: keep, error: keep, debug: keep } as unknown as Console;
        installEmailRedaction(fake);
        const failed = { who: "sam@example.com", config: { request: { auth: "DEEPSECRET" } } };
        fake.error("call failed: %s", failed);
        expect(lines).toEqual([["call failed: { who: '[email]', config: [Object] }"]]);
    });

    it("sends no credential in a Sentry log, and leaves what was logged as it was", async () => {
        const sent: string[] = [];
        Sentry.init({
            dsn: "http://key@127.0.0.1:9/1",
            enableLogs: true,
            integrations: [Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] })],
            beforeSendLog: (log) => {
                sent.push(JSON.stringify(logWithoutCredentials(log)));
                return null;
            },
        });
        const request = { headers: { Authorization: "BARESECRET" }, url: "/x?token=QUERYSECRET" };
        console.error("request failed", request);
        console.warn("retry with ?accessToken=URLSECRET");
        await Sentry.flush(500);
        await Sentry.close(500);
        expect(sent.length).toBeGreaterThan(0);
        expect(request.headers.Authorization).toBe("BARESECRET");
        for (const secret of ["BARESECRET", "QUERYSECRET", "URLSECRET"]) expect(sent.join()).not.toContain(secret);
    });

    it("runs no getter to copy an object or an error, and leaves out what cannot be read", () => {
        const lines: unknown[][] = [];
        const write = (...args: unknown[]) => lines.push(args);
        const fake = { log: write, info: write, warn: write, error: write, debug: write } as unknown as Console;
        installEmailRedaction(fake);
        const throwing = { enumerable: true, get: (): never => { throw new Error("no"); } };
        const failed = Object.defineProperty(new Error("no user sam@example.com"), "config", throwing);
        expect(() => fake.log(failed)).not.toThrow();
        const copy = lines[0][0] as Error & { config: unknown };
        expect([copy.message, copy.config]).toEqual(["no user [email]", "[Getter]"]);
        const nested = Object.defineProperty({ who: "sam@example.com" }, "lazy", throwing);
        expect(withoutEmailsDeep({ nested })).toEqual({ nested: { who: "[email]", lazy: "[Getter]" } });
        const unreadable = Object.defineProperty(new Error("sam@example.com"), "cause", throwing);
        expect((withoutEmails(unreadable) as Error & { cause: unknown }).cause).toBe("[unreadable]");
    });

    it("never reads a format mark out of a first value it had to clean", () => {
        const lines: string[] = [];
        const write = (...args: unknown[]) => lines.push(format(...args));
        const fake = { log: write, info: write, warn: write, error: write, debug: write } as unknown as Console;
        installEmailRedaction(fake);
        fake.log({ note: "sam@example.com %j" }, { count: 7 });
        expect(lines[0]).toContain("%j");
        expect(lines[0]).toContain("{ count: 7 }");
        fake.log({ note: "x@example.com %j" }, { a: { b: { c: { mail: "sam@example.com" } } } });
        expect(lines[1]).not.toContain("@");
    });
});
