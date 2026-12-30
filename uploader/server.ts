import * as Sentry from "@sentry/node";
import { cleanSentryRequest, withoutConsoleLines } from "../libs/shared-utils/src/SentryRequest";
import App from "./src/App";
import { chatFileLimits } from "./src/Service/ChatFileLimits";
import {
    SENTRY_DSN,
    RELEASE_VERSION,
    SENTRY_ENVIRONMENT,
    SENTRY_TRACES_SAMPLE_RATE,
} from "./src/Enum/EnvironmentVariable";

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

        Sentry.init(sentryOptions);
        console.info("Sentry initialized");
    } catch (e) {
        console.error("Error while initializing Sentry", e);
    }
}

void chatFileLimits();
App.listen(8080, () => {
    console.log(`WorkAdventure uploader starting on port 8080!`);
})

export {}
