// What one of our failure reports is on the wire: a real Sentry client set up as the servers set it up, with a transport
// that keeps the envelope instead of sending it. Made-up markers are put everywhere an event can hold something.
import * as Sentry from "@sentry/node";
import { keepAllowlisted, reportFailure, setFailureSender } from "@workadventure/shared-utils";
import { cleanSentryRequest } from "@workadventure/shared-utils/src/SentryRequest";
import { describe, expect, it } from "vitest";

const MARK = "MARKER-not-for-sentry";

interface Written {
    tags: Record<string, string>;
    extra: Record<string, number>;
    contexts: Record<string, Record<string, unknown>>;
    exception: { values: { type: string; value: string; stacktrace: { frames: Record<string, unknown>[] } }[] };
}

/** Puts a marker on every part of an event, at the top and nested, as an integration or a later SDK could. */
function fill() {
    const scope = Sentry.getCurrentScope();
    scope.setUser({ id: MARK, email: MARK, ip_address: MARK });
    scope.setTag("userUuid", MARK);
    scope.setExtra("anything", MARK);
    scope.setContext("custom", { inside: MARK });
    scope.setContext("os", { name: "linux", hostname: MARK });
    scope.addBreadcrumb({ message: MARK });
    scope.addEventProcessor((event) => {
        const thrown = event.exception?.values?.[0];
        if (thrown) {
            Object.assign(thrown, {
                module: MARK,
                thread_id: MARK,
                mechanism: { type: "generic", handled: true, data: { inside: MARK } },
            });
            for (const frame of thrown.stacktrace?.frames ?? []) {
                Object.assign(frame, {
                    function: MARK,
                    module: MARK,
                    context_line: MARK,
                    vars: { x: MARK },
                    module_metadata: { inside: MARK },
                });
            }
        }
        return {
            ...event,
            message: MARK,
            transaction: MARK,
            server_name: MARK,
            request: { url: `https://play.example.test/${MARK}`, data: MARK },
            sdkProcessingMetadata: {
                dynamicSamplingContext: { trace_id: "a".repeat(32), public_key: "public", transaction: MARK },
            },
            contexts: {
                ...event.contexts,
                runtime: { name: "node", version: "1.0", nested: { inside: MARK } },
                trace: { trace_id: "a".repeat(32), span_id: "b".repeat(16), data: { inside: MARK } },
            },
        };
    });
}

describe("a failure report on the wire", () => {
    it("is only its allowed fields", async () => {
        const sent: unknown[] = [];
        const client = new Sentry.NodeClient({
            dsn: "https://public@sentry.example.test/1",
            integrations: [],
            stackParser: Sentry.defaultStackParser,
            beforeSend: (event) => keepAllowlisted(cleanSentryRequest(event)),
            transport: () => ({
                send: (envelope) => {
                    sent.push(envelope);
                    return Promise.resolve({});
                },
                flush: () => Promise.resolve(true),
            }),
        });
        Sentry.getCurrentScope().setClient(client);
        client.init();
        setFailureSender((error, context) => Sentry.captureException(error, context));
        fill();

        reportFailure("back/Test", "Envelope", Object.assign(new Error(MARK), { code: "P2002" }));
        await client.flush(2_000);

        const envelope = sent.find((one) => JSON.stringify(one).includes('"our-failure"')) as [
            Record<string, unknown>,
            [{ type: string }, Written][]
        ];
        expect(envelope).toBeDefined();
        expect(JSON.stringify(sent)).not.toContain(MARK);
        const [header, [[item, event]]] = envelope;
        expect(Object.keys(header).filter((key) => !["event_id", "sent_at", "sdk"].includes(key))).toEqual([]);
        expect(item.type).toBe("event");
        const allowed = [
            "event_id",
            "timestamp",
            "platform",
            "level",
            "release",
            "environment",
            "dist",
            "fingerprint",
            "tags",
            "extra",
            "contexts",
            "exception",
            "debug_meta",
            "sdk",
        ];
        // A key set to undefined is not written on the wire
        const written = JSON.parse(JSON.stringify(event)) as Written;
        expect(Object.keys(written).filter((key) => !allowed.includes(key))).toEqual([]);
        expect(written.tags).toEqual({ area: "back/Test", step: "Envelope", code: "P2002", report: "allowlisted" });
        expect(written.extra).toEqual({ heldSinceLast: 0 });
        for (const context of Object.values(written.contexts)) {
            expect(Object.keys(context).filter((key) => !["name", "version"].includes(key))).toEqual([]);
        }
        const [thrown] = written.exception.values;
        expect(thrown).toMatchObject({ type: "OurFailure", value: "back/Test: Envelope (P2002)" });
        expect(thrown.stacktrace.frames.length).toBeGreaterThan(0);
        for (const frame of thrown.stacktrace.frames) {
            expect(
                Object.keys(frame).filter((key) => !["filename", "abs_path", "lineno", "colno", "in_app"].includes(key))
            ).toEqual([]);
        }
    });
});
