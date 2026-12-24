/**
 * A tiny app under the bot server's own Sentry setup, for tests/sentryRequest.test.ts. It runs in its own process, so
 * the sink that reads what it sends is never traced itself.
 */
import "../../server/instrument";
import * as Sentry from "@sentry/node";
import express from "express";

const app = express();
app.use(express.json());
app.post("/api/proof/:id", (request, response, next) => {
    void (async () => {
        await fetch(String(process.env.PROOF_OUTGOING));
        // An AI span, sent apart from its transaction (streamGenAiSpans)
        Sentry.startSpan(
            {
                op: "gen_ai.chat",
                name: "LLM proof-model",
                attributes: { "gen_ai.request.model": "proof-model", "url.full": String(process.env.PROOF_OUTGOING) },
            },
            () => undefined
        );
        console.warn(`could not finish ${request.originalUrl}`);
        // A provider's refusal can quote what was asked: in an error, and in a line that carries it
        const refused = new Error(`OpenAI API error: 400 you asked "ASKEDSECRET"`);
        console.error("the provider refused", refused);
        Sentry.captureException(refused);
        Sentry.captureException(new Error(`the proof route failed on ${request.originalUrl}`));
        response.send("ok");
    })().catch(next);
});

const server = app.listen(0, "127.0.0.1", () => process.send?.((server.address() as { port: number }).port));
process.on("message", () => {
    void Sentry.flush(5000).then(() => process.exit(0));
});
