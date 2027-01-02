import * as Sentry from "@sentry/node";
import { cleanSentryRequest } from "../../libs/shared-utils/src/SentryRequest";
import { withProviderFrames, withoutProviderWords } from "../utils/sanitizedError";
import { withoutConsoleBreadcrumbs } from "../utils/sentryBreadcrumbs";
import { isDeviceTurnRequest, withoutDeviceTurnRequest } from "../utils/sentryDeviceTurns";
import { keepAllowlisted } from "../../libs/shared-utils/src/ReportFailure";
import { logWithoutCredentials, reportWithoutCredentials } from "./sentryLogs";

const SENTRY_DSN = process.env.SENTRY_DSN_BOT;
// "" must read as unset: the image default is ENV RELEASE_VERSION="", and an empty string
// would otherwise be reported to Sentry as a release name.
const RELEASE_VERSION = process.env.RELEASE_VERSION || process.env.SENTRY_RELEASE || undefined;
const SENTRY_ENVIRONMENT = process.env.SENTRY_ENVIRONMENT;
const parsedRate = parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE || "0.1");
const SENTRY_TRACES_SAMPLE_RATE = isNaN(parsedRate) ? 0.1 : parsedRate;

if (SENTRY_DSN) {
    try {
        const sentryOptions: Sentry.NodeOptions = {
            dsn: SENTRY_DSN,
            release: RELEASE_VERSION,
            environment: SENTRY_ENVIRONMENT,
            tracesSampleRate: SENTRY_TRACES_SAMPLE_RATE,
            // Always sample gen_ai transactions at 100% for complete AI monitoring
            // Non-AI traffic uses the configured background rate
            tracesSampler: (samplingContext: any) => {
                // gen_ai.agent transactions are our async AI processing spans
                if (samplingContext.attributes?.span_type === "gen_ai") {
                    return 1.0;
                }
                return SENTRY_TRACES_SAMPLE_RATE;
            },
            // streamGenAiSpans: true is REQUIRED for Conversations tab.
            streamGenAiSpans: true,
            attachStacktrace: true,
            // Console lines are not kept as breadcrumbs: they can hold what somebody said (#1841)
            beforeBreadcrumb: withoutConsoleBreadcrumbs,
            // Only capture warn/error logs to avoid spamming from debug logging
            enableLogs: true,
            // A request goes to Sentry as its method, path and a few harmless headers; its body is never read. Credentials
            // and emails go out of whatever else is written too.
            // The AI spans are part of their transaction until after beforeSendTransaction, so it cleans them too
            // A provider's error words can quote what was asked, so only its status is sent.
            // A fault reported with a fixed set of fields leaves with those only, whatever request it was raised inside
            beforeSend: (event) =>
                keepAllowlisted(
                    withoutProviderWords(cleanSentryRequest(reportWithoutCredentials(withoutDeviceTurnRequest(event))))
                ),
            beforeSendTransaction: (event) => withoutProviderWords(cleanSentryRequest(reportWithoutCredentials(withoutDeviceTurnRequest(event)))),
            beforeSendLog: (log) => {
                const clean = logWithoutCredentials(log);
                return clean && withProviderFrames(log, withoutProviderWords(cleanSentryRequest(clean)));
            },
            integrations: [
                Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
                // A spoken turn's sound and ticket stay out (see sentryDeviceTurns)
                Sentry.httpIntegration({ maxIncomingRequestBodySize: "none", ignoreIncomingRequests: isDeviceTurnRequest, ignoreIncomingRequestBody: isDeviceTurnRequest }),
            ],
        };

        Sentry.init(sentryOptions);

        console.info("Sentry initialized (AI monitoring + error/warn logging)");
    } catch (e) {
        console.error("Error while initializing Sentry", e);
    }
}
