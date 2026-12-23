import fs from "fs";
import type { Request, Response, Application } from "express";
import Mustache from "mustache";
import { uuid } from "stanza/Utils";
import * as Sentry from "@sentry/node";
import { z } from "zod";
import Debug from "debug";
import { MetaTagsBuilder } from "../services/MetaTagsBuilder";
import { absoluteUrl, requestProtocol } from "../services/AbsoluteUrl";
import { adminService } from "../services/AdminService";
import { buildWebManifest, installRoomUrlOfPage, manifestUrlOfPage } from "../services/WebManifest";
import { getStringPalette, wrapWithStyleTag } from "../services/GenerateCustomColors";
import { notWaHost } from "../middlewares/NotWaHost";
import { version } from "../../../package.json";
import {
    FRONT_ENVIRONMENT_VARIABLES,
    VITE_URL,
    LOGROCKET_ID,
    AUTOLOGIN_URL,
    GOOGLE_DRIVE_PICKER_CLIENT_ID,
} from "../enums/EnvironmentVariable";
import { validateQuery } from "../services/QueryValidator";
import { BaseHttpController } from "./BaseHttpController";
import { gitHubHandOverPage } from "./GitHubHandOverPage";
import { signInHandOverPage } from "./SignInHandOverPage";

const debug = Debug("pusher:requests");

export class FrontController extends BaseHttpController {
    private indexFile: string;
    private redirectToAdminFile: string;
    private script: Promise<string> | undefined;

    constructor(protected app: Application) {
        super(app);

        let indexPath: string;
        if (fs.existsSync("dist/public/index.html")) {
            // In prod mode
            indexPath = "dist/public/index.html";
        } else if (fs.existsSync("index.html")) {
            // In dev mode
            indexPath = "index.html";
        } else {
            throw new Error("Could not find index.html file");
        }

        let redirectToAdminPath: string;
        if (fs.existsSync("dist/public/redirectToAdmin.html")) {
            // In prod mode
            redirectToAdminPath = "dist/public/redirectToAdmin.html";
        } else if (fs.existsSync("redirectToAdmin.html")) {
            // In dev mode
            redirectToAdminPath = "redirectToAdmin.html";
        } else {
            throw new Error("Could not find redirectToAdmin.html file");
        }

        this.indexFile = fs.readFileSync(indexPath, "utf8");
        this.redirectToAdminFile = fs.readFileSync(redirectToAdminPath, "utf8");

        // Pre-parse the index file for speed (and validation)
        Mustache.parse(this.indexFile);
    }

    private async getScript() {
        if (this.script) {
            return this.script;
        }
        this.script = adminService.getCapabilities().then((capabilities) => {
            return (
                "window.env = " +
                JSON.stringify(FRONT_ENVIRONMENT_VARIABLES) +
                "\nwindow.capabilities = " +
                JSON.stringify(capabilities)
            );
        });
        return this.script;
    }

    routes(): void {
        this.front();
    }

    private getFullUrl(req: Request): string {
        const protocol = requestProtocol(req.header("X-Forwarded-Proto"), req.protocol);
        return `${protocol}://${req.get("host")}${req.originalUrl}`;
    }

    front(): void {
        this.app.get("/_/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });
        this.app.post("/_/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        // this.app.get("/*/{*splat}", (req: Request, res: Response) => {
        //     /**
        //      * get infos from map file details
        //      */
        //     return this.displayFront(req, res, this.getFullUrl(req));
        // });
        // this.app.post("/*/{*splat}", (req: Request, res: Response) => {
        //     /**
        //      * get infos from map file details
        //      */
        //     return this.displayFront(req, res, this.getFullUrl(req));
        // });

        this.app.get("/@/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from admin else map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });
        this.app.post("/@/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from admin else map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        this.app.get("/~/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });
        this.app.post("/~/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        this.app.get("/", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        this.app.get("/index.html", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.status(303).redirect("/");
            return;
        });

        this.app.get("/static/images/favicons/manifest.json", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const query = validateQuery(
                req,
                res,
                z.object({
                    url: z.string(),
                })
            );
            if (query === undefined) {
                return;
            }
            return this.displayManifestJson(req, res, query.url);
        });

        this.app.get("/login", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        // @deprecated
        this.app.get("/jwt", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        // @deprecated
        this.app.get("/register/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        this.app.get(
            "/.well-known/cf-custom-hostname-challenge/{*splat}",
            [notWaHost],
            async (req: Request, res: Response) => {
                debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
                try {
                    const response = await adminService.fetchWellKnownChallenge(req.hostname);
                    res.status(200).send(response);
                    return;
                } catch (e) {
                    Sentry.captureException(e);
                    console.error(e);
                    res.status(526).send("Fail on challenging hostname");
                    return;
                }
            }
        );

        this.app.get("/server.json", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.json({
                domain: process.env.PUSHER_URL,
                name: process.env.SERVER_NAME || "WorkAdventure Server",
                motd: process.env.SERVER_MOTD || "A WorkAdventure Server",
                icon: process.env.SERVER_ICON || process.env.PUSHER_URL + "/static/images/favicons/icon-512x512.png",
                version: version + (process.env.NODE_ENV !== "production" ? "-dev" : ""),
            });
            return;
        });

        this.app.get("/src/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.status(303).redirect(`${VITE_URL}${decodeURI(req.path)}`);
        });

        this.app.get("/node_modules/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.status(303).redirect(`${VITE_URL}${decodeURI(req.path)}`);
        });

        this.app.get("/@fs/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.status(303).redirect(`${VITE_URL}${decodeURI(req.path)}`);
        });

        // Serve the OAuth popup callback page at the same origin as the opener.
        // This page sends a postMessage to the opener and closes the popup.
        // The order of this route relative to others doesn't matter since it has
        // a unique static path that won't conflict with any dynamic routes.
        this.app.get("/oauth-popup-callback.html", (req: Request, res: Response) => {
            // GitHub's sign-in (game #2041) is finished by the window that started it, with the person's own sign-in:
            // this page only hands the code over to that window, and to no other site
            if (req.query.oauth === "github") {
                res.type("html").send(
                    gitHubHandOverPage(
                        typeof req.query.state === "string" ? req.query.state : "",
                        typeof req.query.code === "string" ? req.query.code : ""
                    )
                );
                return;
            }
            // An app's sign-in is finished the same way: what came back is handed to an open page of ours, never used on
            // arrival. A ready-made app's comes back as a session_uri alone (the provider waits to hear who is signed in)
            const sessionUri = typeof req.query.session_uri === "string" ? req.query.session_uri : "";
            if (sessionUri || req.query.oauth === "finish") {
                res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" })
                    .type("html")
                    .send(
                        signInHandOverPage(
                            sessionUri
                                ? { sessionUri }
                                : {
                                      state: typeof req.query.state === "string" ? req.query.state : "",
                                      code: typeof req.query.code === "string" ? req.query.code : "",
                                  }
                        )
                    );
                return;
            }
            const isSuccess = (req.query.oauth as string) === "success";
            const errorMessage = (req.query.message as string) || "";
            const iconClass = isSuccess ? "success" : "error";
            const iconHtml = isSuccess ? "&#10003;" : "&#10005;";
            const title = isSuccess ? "OAuth Connected" : "OAuth Failed";

            // Escape </script> sequences inside the message to prevent premature
            // HTML parser script-tag closure when the string appears inside a <script>
            // block (a well-known XSS vector). JSON.stringify handles quotes, newlines,
            // and backslashes, but NOT the HTML-special sequence </script>.
            const safeErrorMessage = JSON.stringify(errorMessage).replace(/<\//g, "<\\/");

            res.type("html").send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      background: #0e0e10; color: #e0e0e0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      display: flex; align-items: center; justify-content: center;
      min-height: 100vh; text-align: center; padding: 2rem;
    }
    .container { max-width: 480px; }
    .icon {
      width: 80px; height: 80px; margin: 0 auto 1.5rem;
      border-radius: 50%; display: flex; align-items: center;
      justify-content: center; font-size: 2.5rem; color: #fff;
    }
    .icon.success { background: #10b981; }
    .icon.error { background: #ef4444; }
    h1 { font-size: 1.5rem; font-weight: 700; margin-bottom: 0.5rem; color: #f0f0f0; }
    p { font-size: 1rem; color: #9ca3af; }
  </style>
</head>
<body>
  <div class="container">
    <div class="icon ${iconClass}">${iconHtml}</div>
    <h1 id="oauth-title">${title}</h1>
    <p id="oauth-message"></p>
    <p id="oauth-countdown" style="margin-top: 1.5rem; font-size: 2rem; font-weight: 700; color: ${
        isSuccess ? "#10b981" : "#ef4444"
    };"></p>
    <p style="margin-top: 0.25rem; font-size: 0.875rem; color: #6b7280;">This window will close automatically</p>
  </div>
  <script>
    var isSuccess = ${isSuccess};
    document.getElementById("oauth-title").textContent = isSuccess ? "OAuth Connected" : "OAuth Failed";
    document.getElementById("oauth-message").textContent = isSuccess ? "Successfully authenticated." : ${safeErrorMessage};
    // Send postMessage immediately so the main window updates right away
    try { if (window.opener) { window.opener.postMessage({ type: isSuccess ? "oauth-success" : "oauth-failure" }, window.location.origin); } }
    catch (e) { /* cross-origin — opener may be null */ }
    // Show 5-second countdown before closing. This prevents race conditions
    // where browser popup.closed reports false-positives during multi-hop
    // OAuth navigation (e.g. Sentry), which would cause the main window to
    // prematurely revert the "Connecting..." state back to "Connect OAuth".
    var countdown = 5;
    document.getElementById("oauth-countdown").textContent = countdown;
    var countdownInterval = setInterval(function() {
      countdown--;
      if (countdown > 0) {
        document.getElementById("oauth-countdown").textContent = countdown;
      } else {
        clearInterval(countdownInterval);
        window.close();
      }
    }, 1000);
  </script>
</body></html>`);
        });
    }

    private async displayFront(req: Request, res: Response, url: string) {
        // The installed app opens "/?installRoom=...": no redirect to the start room, so the game opens the last room.
        // Its colours and tags come from the room it was installed from (the page's colours are only set here).
        const installRoomUrl = installRoomUrlOfPage(url);
        const builder = new MetaTagsBuilder(installRoomUrl ?? url);
        let html = this.indexFile;

        let redirectUrl: string | undefined;

        if (!installRoomUrl) {
            try {
                redirectUrl = await builder.getRedirectUrl();
            } catch (e) {
                console.info(`Cannot get redirect URL "%s"`, url, e);
            }
        }

        if (redirectUrl) {
            const redirect = redirectUrl;
            res.redirect(redirect);
            return;
        }

        // Read the access_key from the query parameter. If it is set, redirect to the admin to attempt a login.
        const accessKey = req.query.access_key;
        if (accessKey && typeof accessKey === "string" && accessKey.length > 0) {
            if (!AUTOLOGIN_URL) {
                res.status(400).send("AUTOLOGIN_URL is not configured.");
                return;
            }
            const html = Mustache.render(this.redirectToAdminFile, {
                accessKey,
                AUTOLOGIN_URL,
            });
            res.set("Cache-Control", "no-cache").type("html").send(html);
            return;
        }

        // get auth token from post /authToken
        const { authToken } = req.body ?? {};

        try {
            const metaTagsData = await builder.getMeta(req.header("User-Agent"));
            const mapDetails = await builder.getMapDetails();
            let option = {};
            const secondaryPalette = getStringPalette(mapDetails?.primaryColor, "secondary");
            const contrastPalette = getStringPalette(mapDetails?.backgroundColor, "contrast", true);
            let cssVariablesOverride = "";
            if (secondaryPalette || contrastPalette) {
                cssVariablesOverride = wrapWithStyleTag(`${secondaryPalette}\n${contrastPalette}`);
            }
            if (req.query.logrocket === "true" && LOGROCKET_ID != undefined) {
                option = {
                    ...option,
                    /* TODO change it to push data from admin */
                    logRocketId: LOGROCKET_ID,
                    userId: uuid(),
                };
            }
            html = Mustache.render(this.indexFile, {
                ...metaTagsData,
                cardImage: absoluteUrl(metaTagsData.cardImage, url),
                // TODO change it to push data from admin
                msApplicationTileImage: metaTagsData.favIcons[metaTagsData.favIcons.length - 1].src,
                url,
                manifestUrl:
                    manifestUrlOfPage(url) ?? "/static/images/favicons/manifest.json?url=" + encodeURIComponent(url),
                script: await this.getScript(),
                authToken: authToken,
                googleDrivePickerClientId: GOOGLE_DRIVE_PICKER_CLIENT_ID,
                cssVariablesOverride,
                ...option,
            });
        } catch (e) {
            console.info(`Cannot render metatags on "%"`, url, e);
        }

        res.set("Cache-Control", "no-cache").type("html").send(html);
        return;
    }

    private async displayManifestJson(req: Request, res: Response, url: string) {
        const builder = new MetaTagsBuilder(url);

        const metaTagsData = await builder.getMeta(req.header("User-Agent"));

        const manifest = buildWebManifest(metaTagsData, url);

        res.contentType("application/manifest+json").json(manifest);
        return;
    }
}
