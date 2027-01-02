import * as Sentry from "@sentry/node";
import { cleanSentryRequest, withoutConsoleLines } from "../libs/shared-utils/src/SentryRequest";
import App from "./src/App";
import {
    SENTRY_DSN,
    RELEASE_VERSION,
    SENTRY_ENVIRONMENT,
    SENTRY_TRACES_SAMPLE_RATE,
} from "./src/Enum/EnvironmentVariable";
import { keepAllowlisted, setFailureSender } from "./src/Service/ReportFailure";

// Sentry integration
if (SENTRY_DSN) {
    try {
        const sentryOptions: Sentry.NodeOptions = {
            dsn: SENTRY_DSN,
            release: RELEASE_VERSION,
            environment: SENTRY_ENVIRONMENT,
            tracesSampleRate: SENTRY_TRACES_SAMPLE_RATE,
            attachStacktrace: true,
            // A request goes to Sentry as its method, path and a few harmless headers; its body is never read
            beforeBreadcrumb: withoutConsoleLines,
            beforeSend: cleanSentryRequest,
            beforeSendTransaction: cleanSentryRequest,
            integrations: [Sentry.httpIntegration({ maxIncomingRequestBodySize: "none" })],
        };

        Sentry.init({ ...sentryOptions, beforeSend: (event) => keepAllowlisted(cleanSentryRequest(event)) });
        setFailureSender((error, context) => Sentry.captureException(error, context));
        console.info("Sentry initialized");
    } catch (e) {
        console.error("Error while initializing Sentry", e);
    }
}

App.listen(8080, () => {
    console.log(`WorkAdventure uploader starting on port 8080!`);
})

export {}
