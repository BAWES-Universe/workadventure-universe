// lib/server.ts
import * as Sentry from "@sentry/node";
import { keepAllowlisted, setFailureSender, reportFailure } from "@workadventure/shared-utils";
import { cleanSentryRequest, withoutConsoleLines } from "@workadventure/shared-utils/src/SentryRequest";
import App from "./App";
import {
    ENABLE_TELEMETRY,
    SENTRY_DSN,
    RELEASE_VERSION,
    SENTRY_ENVIRONMENT,
    SENTRY_TRACES_SAMPLE_RATE,
} from "./Enum/EnvironmentVariable";
import { telemetryService } from "./Services/TelemetryService";

if (ENABLE_TELEMETRY) {
    telemetryService.startTelemetry().catch((e) => {
        console.error(e);
        reportFailure("back/server", "failed", e);
    });
}

// Sentry integration
if (SENTRY_DSN != undefined) {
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
        reportFailure("back/server", "Error while initializing Sentry", e);
    }
}

(async () => {
    await App.init();
    App.listen();
    App.grpcListen();
})().catch((e) => {
    console.error(e);
    Sentry.captureException(e);
});
