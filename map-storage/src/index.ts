import * as fs from "fs";
import * as Sentry from "@sentry/node";
import { keepAllowlisted, setFailureSender, reportFailure } from "@workadventure/shared-utils/src/ReportFailure";
import * as grpc from "@grpc/grpc-js";
import express from "express";
import cors from "cors";
import { MapStorageService } from "@workadventure/messages/src/ts-proto-generated/services";
import passport from "passport";
import bodyParser from "body-parser";
import { setErrorHandler } from "@workadventure/shared-utils/src/ErrorHandler";
import { cleanSentryRequest, withoutConsoleLines } from "@workadventure/shared-utils/src/SentryRequest";
import { mapStorageServer } from "./MapStorageServer";
import { mapsManager } from "./MapsManager";
import { noStoreOnError, noStoreWhenNotServed, proxyFiles } from "./FileFetcher/FileFetcher";
import { UploadController } from "./Upload/UploadController";
import { fileSystem } from "./fileSystem";
import { passportStrategies } from "./Services/Authentication";
import { mapPathUsingDomain } from "./Services/PathMapper";
import { ValidatorController } from "./Upload/ValidatorController";
import {
    SENTRY_DSN,
    RELEASE_VERSION,
    WEB_HOOK_URL,
    SENTRY_TRACES_SAMPLE_RATE,
    SENTRY_ENVIRONMENT,
    GRPC_MAX_MESSAGE_SIZE,
    BODY_PARSER_JSON_SIZE_LIMIT,
} from "./Enum/EnvironmentVariable";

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

        setErrorHandler((error: Error) => {
            console.error(`[${new Date().toISOString()}]`, error);
            Sentry.captureException(error);
        });

        console.info(`[${new Date().toISOString()}] Sentry initialized`);
    } catch (e) {
        console.error(`[${new Date().toISOString()}] Error while initializing Sentry`, e);
        reportFailure("map-storage/index", "Error while initializing Sentry", e);
    }
}
import { MapListService } from "./Services/MapListService";
import { WebHookService } from "./Services/WebHookService";
import { PingController } from "./Upload/PingController";
import { ResourceUrlModule } from "./Modules/ResourceUrlModule";
import { hookManager } from "./Modules/HookManager";
import { FileModule } from "./Modules/FileModule";
import { verifyJWT } from "./Services/VerifyJwt";

const resourceUrlModule = new ResourceUrlModule();
resourceUrlModule.init(hookManager);

const fileModule = new FileModule();
fileModule.init(hookManager);

const server = new grpc.Server({
    "grpc.max_receive_message_length": GRPC_MAX_MESSAGE_SIZE, // 20 MB
    "grpc.max_send_message_length": GRPC_MAX_MESSAGE_SIZE, // 20 MB
});
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
//@ts-ignore
server.addService(MapStorageService, mapStorageServer);

server.bindAsync(`0.0.0.0:50053`, grpc.ServerCredentials.createInsecure(), (err, port) => {
    if (err) {
        throw err;
    }
    console.info(`[${new Date().toISOString()}] Application is running`);
    console.info(`[${new Date().toISOString()}] gRPC port is 50053`);
    server.start();
});

const app = express();
// We need to trust the proxy in order to be able to bind the "X-Forwarded-Host" header to the hostname.
app.set("trust proxy", true);
app.use(cors());
app.use((request, response, next) => {
    response.set("X-Content-Type-Options", "nosniff");
    next();
});
app.use(
    bodyParser.json({
        type: ["application/json", "application/json-patch+json"],
        limit: BODY_PARSER_JSON_SIZE_LIMIT,
    })
);

for (const passportStrategy of passportStrategies) {
    passport.use(passportStrategy);
}
app.use(passport.initialize());

app.get(/.*\.wam$/, (req, res, next) => {
    const wamPath = req.path;
    const domain = req.hostname;
    if (wamPath.includes("..") || domain.includes("..")) {
        res.status(400).send("Invalid request");
        return;
    }
    const key = mapPathUsingDomain(wamPath, domain);

    res.setHeader("Content-Type", "application/json");
    // Let's disable any kind of cache (we allow for a 5 seconds cache just to avoid spamming the server and
    // to allow a CDN to take over the load). 5 seconds is ok, because it is lower than the 30 seconds of
    // the command queue.
    res.setHeader("Cache-Control", "max-age=5");

    // Maybe the map is already in memory (in case this map is edited by the current map storage)
    const gameMap = mapsManager.getGameMap(key);
    if (gameMap) {
        res.send(gameMap.getWam());
    } else {
        // Let's load the map, but do not put it in memory (because it might become outdated if another map-storage
        // changes the map)
        fileSystem.serveStaticFile(key, res, next);
    }
});

app.get("/ping", (req, res) => {
    res.send("pong");
});

const mapListService = new MapListService(fileSystem, new WebHookService(WEB_HOOK_URL));
new UploadController(app, fileSystem, mapListService);
new ValidatorController(app);
new PingController(app);

// Uploaded documents and sounds (#1626) are read only with the map's access token
app.get(
    ["/private/files/{*splat}", "/private/sounds/{*splat}"],
    (req, res, next) => {
        Promise.resolve(
            verifyJWT(req, res, (error?: unknown) => {
                if (!error) res.locals.mapTokenChecked = true;
                next(error);
            })
        ).catch(next);
    },
    proxyFiles(fileSystem)
);

app.use(proxyFiles(fileSystem));

// Check that the dist-ui directory exists
if (fs.existsSync("dist-ui")) {
    app.use("/ui", express.static("dist-ui"));
    app.get("/ui/{*splat}", (req, res, next) => {
        res.sendFile("index.html", { root: "dist-ui" });
    });
}

// Nothing above served the request: its "not found" or error is never cached.
app.use(noStoreWhenNotServed);
app.use(noStoreOnError);

app.listen(3000, () => {
    console.info(`[${new Date().toISOString()}] Application is running on port 3000`);
});
