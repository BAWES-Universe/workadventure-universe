/**
 * What the bot server sends to Sentry about a request: its method, path and a few harmless headers, and nothing else.
 * A real request to a real app under server/instrument.ts, read at a local sink.
 */
import { fork } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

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
    "user-agent": "proof-agent",
};

describe("Sentry and requests", () => {
    it("sends nothing private for a real request, in errors, traces, AI spans or logs", async () => {
        const received: string[] = [];
        const sink = http.createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", () => {
                const body = Buffer.concat(chunks);
                if (request.url?.startsWith("/api/")) {
                    received.push(
                        (request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString()
                    );
                }
                response.end("{}");
            });
        });
        await new Promise<void>((done) => sink.listen(0, "127.0.0.1", done));
        const sinkPort = (sink.address() as { port: number }).port;
        const app = fork(path.join(__dirname, "fixtures/sentryRequestApp.ts"), [], {
            execArgv: ["--import", "tsx"],
            env: {
                ...process.env,
                SENTRY_DSN_BOT: `http://public@127.0.0.1:${sinkPort}/1`,
                SENTRY_TRACES_SAMPLE_RATE: "1",
                PROOF_OUTGOING: `http://127.0.0.1:${sinkPort}/outgoing?token=OUTGOINGSECRET`,
            },
            stdio: ["ignore", "ignore", "inherit", "ipc"],
        });
        try {
            const port = await new Promise<number>((done, fail) => {
                app.once("message", (message) => done(message as number));
                app.once("exit", (code) => fail(new Error(`the app stopped (${String(code)})`)));
            });
            await fetch(`http://127.0.0.1:${port}/api/proof/7?token=QUERYSECRET`, {
                method: "POST",
                headers: HEADERS,
                body: '{"message":"BODYSECRET","history":["HISTSECRET"]}',
            });
            const exited = new Promise((done) => app.once("exit", done));
            app.send("flush");
            await exited;
        } finally {
            app.kill();
            sink.close();
        }
        const sent = received.join("\n");
        for (const item of ['"type":"event"', '"type":"transaction"', '"type":"span"', '"type":"log"']) {
            expect(sent).toContain(item);
        }
        expect(sent).toContain("the proof route failed on /api/proof/7");
        expect(sent).toContain("could not finish /api/proof/7");
        expect(sent).toContain('"stacktrace"');
        expect(sent).toContain("OpenAI API error: 400");
        expect(sent).toContain("the provider refused");
        // The line in the log keeps where it failed
        expect(sent).toMatch(/OpenAI API error: 400\\n\s+at /);
        expect(sent).toContain("/api/proof/:id");
        expect(sent).toContain("proof-agent");
        expect(sent.match(/[A-Z]+SECRET|203\.0\.113\.\d+/g)).toBeNull();
    }, 60000);
});
