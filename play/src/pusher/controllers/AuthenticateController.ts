import fs from "fs";
import { v4 } from "uuid";
import type { MeResponse, RegisterData } from "@workadventure/messages";
import { MeRequest } from "@workadventure/messages";
import { z } from "zod";
import { JsonWebTokenError } from "jsonwebtoken";
import Mustache from "mustache";
import type { Application } from "express";
import { errors as openIdErrors } from "openid-client";
import Debug from "debug";
import type { AuthTokenData } from "../services/JWTTokenManager";
import { jwtTokenManager } from "../services/JWTTokenManager";
import { openIDClient } from "../services/OpenIDClient";
import { DISABLE_ANONYMOUS, FRONT_URL, MATRIX_PUBLIC_URI, PUSHER_URL } from "../enums/EnvironmentVariable";
import { adminService } from "../services/AdminService";
import { validateQuery } from "../services/QueryValidator";
import { VerifyDomainService } from "../services/verifyDomain/VerifyDomainService";
import { matrixProvider } from "../services/MatrixProvider";
import { renewedTokenMemo } from "../services/RenewedTokenMemo";
import { timeEntry } from "./EntryTiming";
import { BaseHttpController } from "./BaseHttpController";

const debug = Debug("pusher:requests");
// The account's name from Orbit wins over any other the answer carries (the game token's from sign-in, which can be
// older, or a provider claim), and /me says whether it had one (#1192). The game keeps only the account's.
const GUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The guest id in a guest token this pusher signed, for a person who just signed in as `accountIdentifier`; undefined
 * for anything else (no token, not ours, expired, an account's token, the account's own id). Only this id ever goes to
 * Orbit: it proves which guest id this device held, so the guest's visits can join the account.
 */
function guestIdFromToken(guestToken: string | undefined, accountIdentifier: string): string | undefined {
    if (!guestToken) return undefined;
    try {
        const guest = jwtTokenManager.verifyJWTToken(guestToken, false);
        if (guest.accessToken || guest.identifier === accountIdentifier || !GUEST_ID.test(guest.identifier)) {
            return undefined;
        }
        return guest.identifier;
    } catch {
        return undefined;
    }
}

function withNameSource<T extends { username?: string | null }>(response: T, accountName: string | null | undefined) {
    return accountName
        ? { ...response, username: accountName, usernameFromAccount: true }
        : { ...response, usernameFromAccount: false };
}

function shouldRefreshAccessToken(err: unknown): boolean {
    if (!(err instanceof openIdErrors.OPError)) {
        return false;
    }

    return err.error === "invalid_token" || err.response?.statusCode === 401;
}

/** True when the provider no longer accepts the access token it checked, which is when it can be renewed. */
async function accessTokenHasRunOut(check: Promise<unknown>): Promise<boolean> {
    try {
        await check;
        return false;
    } catch (err) {
        return shouldRefreshAccessToken(err);
    }
}

export class AuthenticateController extends BaseHttpController {
    private readonly redirectToMatrixFile: string;
    private readonly redirectToPlayFile: string;
    constructor(app: Application) {
        super(app);

        let redirectToMatrixPath: string;
        if (fs.existsSync("dist/public/redirectToMatrix.html")) {
            // In prod mode
            redirectToMatrixPath = "dist/public/redirectToMatrix.html";
        } else if (fs.existsSync("redirectToMatrix.html")) {
            // In dev mode
            redirectToMatrixPath = "redirectToMatrix.html";
        } else {
            throw new Error("Could not find redirectToMatrix.html file");
        }

        this.redirectToMatrixFile = fs.readFileSync(redirectToMatrixPath, "utf8");

        // Pre-parse the file for speed (and validation)
        Mustache.parse(this.redirectToMatrixFile);

        let redirectToPlayPath: string;
        if (fs.existsSync("dist/public/redirectToPlay.html")) {
            // In prod mode
            redirectToPlayPath = "dist/public/redirectToPlay.html";
        } else if (fs.existsSync("redirectToPlay.html")) {
            // In dev mode
            redirectToPlayPath = "redirectToPlay.html";
        } else {
            throw new Error("Could not find redirectToPlay.html file");
        }

        this.redirectToPlayFile = fs.readFileSync(redirectToPlayPath, "utf8");

        // Pre-parse the file for speed (and validation)
        Mustache.parse(this.redirectToPlayFile);
    }

    routes(): void {
        this.openIDLogin();
        this.me();
        this.openIDCallback();
        this.matrixCallback();
        this.logoutCallback();
        this.register();
        this.anonymLogin();
        this.profileCallback();
        this.logoutUser();
    }

    private openIDLogin(): void {
        /**
         * @openapi
         * /login-screen:
         *   get:
         *     description: Redirects the user to the OpenID login screen
         *     parameters:
         *      - name: "nonce"
         *        in: "query"
         *        description: "todo"
         *        required: true
         *        type: "string"
         *      - name: "state"
         *        in: "query"
         *        description: "todo"
         *        required: true
         *        type: "string"
         *      - name: "playUri"
         *        in: "query"
         *        description: "todo"
         *        required: false
         *        type: "string"
         *     responses:
         *       302:
         *         description: Redirects the user to the OpenID login screen
         *
         */

        this.app.get("/login-screen", async (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const query = validateQuery(
                req,
                res,
                z.object({
                    playUri: z.string(),
                    manuallyTriggered: z.literal("true").optional(),
                    chatRoomId: z.string().optional(),
                    providerId: z.string().optional(),
                    providerScopes: z.string().array().optional(), // Optional scopes to request
                })
            );
            if (query === undefined) {
                return;
            }

            // Let's validate the playUri (we don't want a hacker to forge a URL that will redirect to a malicious URL)
            const verifyDomainService_ = VerifyDomainService.get(await adminService.getCapabilities());
            const verifyDomainResult = await verifyDomainService_.verifyDomain(query.playUri);
            if (!verifyDomainResult) {
                res.status(403);
                res.send("Unauthorized domain in playUri");
                return;
            }

            const loginUri = await openIDClient.authorizationUrl(
                res,
                query.playUri,
                req,
                query.manuallyTriggered,
                query.chatRoomId,
                query.providerId,
                query.providerScopes
            );
            res.cookie("playUri", query.playUri, {
                httpOnly: true, // dont let browser javascript access cookie ever
                secure: req.secure, // only use cookie over https
                sameSite: req.secure ? "none" : "lax", // 'none' required for cross-site redirects, but only works with secure
            });

            res.redirect(loginUri);
            return;
        });
    }

    private me(): void {
        /**
         * @openapi
         * /me:
         *   get:
         *     description: TODO
         *     parameters:
         *      - name: "code"
         *        in: "query"
         *        description: "todo"
         *        required: false
         *        type: "string"
         *      - name: "nonce"
         *        in: "query"
         *        description: "todo"
         *        required: false
         *        type: "string"
         *      - name: "token"
         *        in: "query"
         *        description: "todo"
         *        required: false
         *        type: "string"
         *      - name: "playUri"
         *        in: "query"
         *        description: "todo"
         *        required: true
         *        type: "string"
         *     responses:
         *       200:
         *         description: Response to the /me endpoint
         *         schema:
         *           $ref: '#/definitions/MeResponse'
         *       401:
         *         description: Thrown when the token is invalid
         */

        this.app.get("/me", async (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const IPAddress = req.header("x-forwarded-for") ?? "";
            const query = validateQuery(req, res, MeRequest);
            if (query === undefined) {
                return;
            }
            // The chat ID in the query is not passed on: the browser could claim anyone's. Orbit only saves one the
            // game checked with the Matrix server (SocketManager.handleUpdateChatId).
            const { token, playUri, localStorageCompanionTextureId, refresh, name, guestToken } = query;
            let localStorageCharacterTextureIds = query["localStorageCharacterTextureIds[]"];
            if (typeof localStorageCharacterTextureIds === "string") {
                localStorageCharacterTextureIds = [localStorageCharacterTextureIds];
            }
            try {
                const authTokenData: AuthTokenData = await timeEntry(res, "token", () =>
                    jwtTokenManager.verifyJWTToken(token, false)
                );
                const { refreshToken } = authTokenData;
                // The access token the game sent is checked with the provider at most once per request.
                let sentTokenCheck: ReturnType<typeof openIDClient.checkTokenAuth> | undefined;
                const checkSentToken = (accessToken: string) =>
                    (sentTokenCheck ??= timeEntry(res, "identity", () => openIDClient.checkTokenAuth(accessToken)));
                // Start the already-required provider check while preparing the guest handover. Without a
                // refresh token Orbit may refuse before any provider call. Keep that path in its original order.
                const expired =
                    authTokenData.accessToken && refreshToken && refresh !== "true"
                        ? accessTokenHasRunOut(checkSentToken(authTokenData.accessToken))
                        : undefined;
                const previousGuestUuid = authTokenData.accessToken
                    ? guestIdFromToken(guestToken, authTokenData.identifier)
                    : undefined;

                //Get user data from Admin Back Office
                //This is very important to create User Local in LocalStorage in WorkAdventure
                const fetchUserData = (accessToken: string | undefined) =>
                    adminService.fetchMemberDataByUuid(
                        authTokenData.identifier,
                        accessToken,
                        playUri,
                        IPAddress,
                        localStorageCharacterTextureIds ?? [],
                        localStorageCompanionTextureId,
                        req.header("accept-language"),
                        authTokenData.tags,
                        undefined,
                        // A guest is answered by the name they saved, like a join does. A member's name comes from
                        // their account.
                        authTokenData.accessToken ? undefined : name?.trim().slice(0, 100) || undefined,
                        previousGuestUuid,
                        // Page load, not the room entry: the join that follows is the visit, so this ask saves none
                        // and posts no Discord note. Otherwise one entry counted as two visits (#1233).
                        false
                    );
                // Renews the access token through the refresh token, once per request. Null when there is nothing to
                // renew with or the provider refuses.
                const renewWithProvider = async () => {
                    if (!refreshToken) return null;
                    try {
                        const refreshed = await openIDClient.refreshAccessToken(refreshToken);
                        const checked = await openIDClient.checkTokenAuth(refreshed.access_token);
                        const authToken = jwtTokenManager.createAuthToken({
                            identifier: authTokenData.identifier,
                            accessToken: refreshed.access_token,
                            refreshToken: refreshed.refresh_token ?? refreshToken,
                            username: authTokenData.username,
                            locale: authTokenData.locale,
                            tags: authTokenData.tags,
                            matrixUserId: authTokenData.matrixUserId,
                        });
                        return { authToken, accessToken: refreshed.access_token, checked };
                    } catch (refreshErr) {
                        console.warn("OIDC silent refresh failed, forcing re-login", refreshErr);
                        return null;
                    }
                };
                // A provider that cancels the old refresh token on renewal would refuse a second renewal of the same
                // game token, e.g. one the browser sent again after it stopped waiting for the first answer. So the
                // renewed token is remembered for a minute and handed out again (see RenewedTokenMemo).
                const doRenewTokens = () =>
                    refreshToken
                        ? renewedTokenMemo.renew(token, authTokenData.identifier, renewWithProvider)
                        : renewWithProvider();
                let renewalInFlight: ReturnType<typeof doRenewTokens> | undefined;
                const renewTokens = () => (renewalInFlight ??= timeEntry(res, "renewal", doRenewTokens));

                // Renew an access token that ran out before asking Orbit, not after: Orbit can't check one that ran
                // out, so it would answer and record a signed-in player as an unverified guest (game #1232), even
                // in a public room where it lets them in. A renewal the caller asked for is done first too. When
                // the renewal fails, Orbit is asked with the token the game sent, as before.
                const renewedFirst =
                    authTokenData.accessToken && refreshToken && (refresh === "true" || (await expired))
                        ? await renewTokens()
                        : null;
                const firstUserData = await timeEntry(res, "access", () =>
                    fetchUserData(renewedFirst?.accessToken ?? authTokenData.accessToken)
                );
                if (firstUserData.status === "error") {
                    // A refusal stays one. After a renewal, send the renewed token along, so the client keeps the
                    // one that works.
                    res.json(renewedFirst ? { ...firstUserData, authToken: renewedFirst.authToken } : firstUserData);
                    return;
                }
                const resUserData = firstUserData;
                // Orbit knew the player with the renewed token: answer with that token, no need to check the old one.
                const answeredWithRenewedToken = renewedFirst !== null;

                if (authTokenData.accessToken == undefined) {
                    //if not nonce and code, anonymous user connected
                    //get data with identifier and return token
                    res.json({
                        authToken: token,
                        username: authTokenData?.username,
                        locale: authTokenData?.locale,
                        // TODO: replace ... with each property
                        ...resUserData,
                        matrixUserId: authTokenData?.matrixUserId,
                        matrixServerUrl: MATRIX_PUBLIC_URI,
                    } satisfies MeResponse);
                    return;
                }

                // Answers with a game token carrying a renewed access token; false when the refresh fails.
                const respondWithRefreshedToken = async (): Promise<boolean> => {
                    const renewed = await renewTokens();
                    if (!renewed) return false;
                    res.json(
                        withNameSource(
                            {
                                username: authTokenData?.username,
                                authToken: renewed.authToken,
                                locale: authTokenData?.locale,
                                matrixUserId: authTokenData?.matrixUserId,
                                matrixServerUrl:
                                    (renewed.checked.matrix_url as string | undefined) ?? MATRIX_PUBLIC_URI,
                                ...resUserData,
                                ...renewed.checked,
                            },
                            resUserData.username
                        ) satisfies MeResponse
                    );
                    return true;
                };

                // The caller says this access token was refused: renew it even if the provider still accepts it.
                // If that fails, fall through to the usual check, which keeps a token that is still good.
                if ((refresh === "true" || answeredWithRenewedToken) && (await respondWithRefreshedToken())) return;

                try {
                    const resCheckTokenAuth = await checkSentToken(authTokenData.accessToken);
                    res.json(
                        withNameSource(
                            {
                                username: authTokenData?.username,
                                authToken: token,
                                locale: authTokenData?.locale,
                                matrixUserId: authTokenData?.matrixUserId,
                                matrixServerUrl:
                                    (resCheckTokenAuth.matrix_url as string | undefined) ?? MATRIX_PUBLIC_URI,
                                // TODO: replace ... with each property
                                ...resUserData,
                                ...resCheckTokenAuth,
                            },
                            resUserData.username
                        ) satisfies MeResponse
                    );
                } catch (err) {
                    if (shouldRefreshAccessToken(err) && (await respondWithRefreshedToken())) return;
                    console.warn("Error while checking token auth", err);
                    if (!shouldRefreshAccessToken(err)) {
                        throw err;
                    }
                    throw new JsonWebTokenError("Invalid token");
                }
                return;
            } catch (err) {
                if (err instanceof JsonWebTokenError) {
                    res.status(401);
                    res.send("Invalid token");
                    return;
                }

                /*if (isAxiosError(err)) {
                    const errorType = ErrorApiData.safeParse(err?.response?.data);
                    if (errorType.success) {
                        const status = err?.response?.status ?? 500;
                        res.atomic(() => {
                            res.sendStatus(status);
                            res.json(errorType.data);
                        });
                        return;
                    }
                }*/
                throw err;
            }
        });
    }

    private openIDCallback(): void {
        /**
         * @openapi
         * /openid-callback:
         *   get:
         *     description: This endpoint is meant to be called by the OpenID provider after the OpenID provider handles a login attempt. The OpenID provider redirects the browser to this endpoint.
         *     parameters:
         *      - name: "code"
         *        in: "query"
         *        description: "A unique code to be exchanged for an authentication token"
         *        required: false
         *        type: "string"
         *      - name: "nonce"
         *        in: "query"
         *        description: "todo"
         *        required: false
         *        type: "string"
         *     responses:
         *       302:
         *         description: Redirects to play once authentication is done, unless we use an AdminAPI (in this case, we redirect to the AdminAPI with same parameters)
         */

        this.app.get("/openid-callback", async (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const playUri = req.cookies.playUri;
            if (!playUri) {
                throw new Error("Missing playUri in cookies");
            }

            let userInfo = null;
            try {
                userInfo = await openIDClient.getUserInfo(req, res, playUri);
            } catch (err) {
                //if no access on openid provider, return error
                console.error("An error occurred while connecting to OpenID Provider => ", err);
                res.status(500);
                res.send("An error occurred while connecting to OpenID Provider");
                return;
            }
            const email = userInfo.email || userInfo.sub;
            if (!email) {
                throw new Error("No email in the response");
            }
            const authToken = jwtTokenManager.createAuthToken({
                identifier: email,
                accessToken: userInfo?.access_token,
                refreshToken: userInfo?.refresh_token,
                username: userInfo?.username,
                locale: userInfo?.locale,
                tags: userInfo?.tags,
                matrixUserId: email ? matrixProvider.getBareMatrixIdFromEmail(email) : undefined,
            });

            const matrixPublicUri = userInfo.matrix_url ?? MATRIX_PUBLIC_URI;

            // If Matrix is configured, we need to get an access token for the Synapse server
            if (matrixPublicUri) {
                // TODO: check Matrix server login parameters to be sure we can connect

                const matrixCallbackUrl = new URL("/matrix-callback", PUSHER_URL).toString();
                let redirectPath = "/_matrix/client/v3/login/sso/redirect";
                if (userInfo.matrix_identity_provider) {
                    redirectPath += "/" + userInfo.matrix_identity_provider;
                }
                const matrixRedirectUrl = new URL(redirectPath, matrixPublicUri);
                matrixRedirectUrl.searchParams.append("redirectUrl", matrixCallbackUrl);

                // Note: the authToken cannot be saved in a cookie because sometimes, it can be pretty large (>4kB)
                // Therefore, we use localStorage to store it. So we need to render an HTML page with a script that will
                // save the token in localStorage
                const html = Mustache.render(this.redirectToMatrixFile, {
                    authToken,
                    matrixRedirectUrl: matrixRedirectUrl.toString(),
                });

                res.type("html").send(html);

                return;
            }

            res.clearCookie("playUri");
            // FIXME: possibly redirect to Admin instead.
            res.redirect(playUri + "?token=" + encodeURIComponent(authToken));
            return;
        });
    }

    private matrixCallback(): void {
        /**
         * @openapi
         * /matrix-callback:
         *   get:
         *     description: This endpoint is meant to be called by the Matrix server (Synapse) after the OpenID provider connected to Synapse handles a login attempt. Synapse redirects the browser to this endpoint.
         *     parameters:
         *      - name: "loginToken"
         *        in: "query"
         *        description: "A unique token that can be exchanged for a Matrix authentication token"
         *        required: true
         *        type: "string"
         *     responses:
         *       302:
         *         description: Redirects to play once authentication is done.
         */
        this.app.get("/matrix-callback", (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const playUri = req.cookies.playUri;
            if (!playUri) {
                throw new Error("Missing playUri in cookies");
            }

            const query = validateQuery(
                req,
                res,
                z.object({ loginToken: z.string(), chatRoomId: z.string().optional() })
            );
            if (query === undefined) {
                return;
            }

            res.clearCookie("playUri");
            res.clearCookie("authToken");
            const playUriUrl = new URL(req.cookies.playUri);
            playUriUrl.searchParams.append("matrixLoginToken", query.loginToken);

            if (query.chatRoomId) {
                playUriUrl.searchParams.append("chatRoomId", query.chatRoomId);
            }

            const html = Mustache.render(this.redirectToPlayFile, {
                playUri: playUriUrl.toString(),
            });
            res.type("html").send(html);
            return;
        });
    }

    /**
     * @openapi
     * /register:
     *   post:
     *     description: Try to login with an admin token
     *     parameters:
     *      - name: "organizationMemberToken"
     *        in: "body"
     *        description: "A token allowing a user to connect to a given world"
     *        required: true
     *        type: "string"
     *     responses:
     *       200:
     *         description: The details of the logged user
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 authToken:
     *                   type: string
     *                   description: A unique identification JWT token
     *                 userUuid:
     *                   type: string
     *                   description: Unique user ID
     *                 email:
     *                   type: string|null
     *                   description: The email of the user
     *                   example: john.doe@example.com
     *                 roomUrl:
     *                   type: string
     *                   description: The room URL to connect to
     *                   example: https://play.workadventu.re/@/foo/bar/baz
     *                 organizationMemberToken:
     *                   type: string|null
     *                   description: TODO- unclear. It seems to be sent back from the request?
     *                   example: ???
     *                 mapUrlStart:
     *                   type: string
     *                   description: TODO- unclear. I cannot find any use of this
     *                   example: ???
     *                 messages:
     *                   type: array
     *                   description: The list of messages to be displayed when the user logs?
     *                   example: ???
     */
    private register(): void {
        this.app.options("/register", (req, res) => {
            res.status(200).send("");
        });

        this.app.post("/register", async (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const param = req.body;

            //todo: what to do if the organizationMemberToken is already used?
            const organizationMemberToken: string | null = param.organizationMemberToken;
            const playUri: string | null = param.playUri;

            if (typeof organizationMemberToken != "string") throw new Error("No organization token");
            const data = await adminService.fetchMemberDataByToken(
                organizationMemberToken,
                playUri,
                req.header("accept-language")
            );
            const userUuid = data.userUuid;
            const email = data.email;
            const roomUrl = data.roomUrl;
            const mapUrlStart = data.mapUrlStart;
            const matrixUserId = email ? matrixProvider.getBareMatrixIdFromEmail(email) : undefined;

            const authToken = jwtTokenManager.createAuthToken({
                identifier: email || userUuid,
                tags: [],
                matrixUserId,
            });

            res.json({
                authToken,
                userUuid,
                email,
                roomUrl,
                mapUrlStart,
                organizationMemberToken,
            } satisfies RegisterData);
        });
    }

    /**
     * @openapi
     * /anonymLogin:
     *   post:
     *     description: Generates an "anonymous" JWT token allowing to connect to WorkAdventure anonymously.
     *     responses:
     *       200:
     *         description: The details of the logged user
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 authToken:
     *                   type: string
     *                   description: A unique identification JWT token
     *                 userUuid:
     *                   type: string
     *                   description: Unique user ID
     *       403:
     *         description: Anonymous login is disabled at the configuration level (environment variable DISABLE_ANONYMOUS = true)
     */
    private anonymLogin(): void {
        this.app.post("/anonymLogin", (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            if (DISABLE_ANONYMOUS) {
                res.status(403).send("");
                return;
            } else {
                const userUuid = v4();
                const authToken = jwtTokenManager.createAuthToken({ identifier: userUuid });
                res.json({
                    authToken,
                    userUuid,
                });
                return;
            }
        });
    }

    /**
     * @openapi
     * /profile-callback:
     *   get:
     *     description: ???
     *     parameters:
     *      - name: "token"
     *        in: "query"
     *        description: "A JWT authentication token ???"
     *        required: true
     *        type: "string"
     *      - name: "playUri"
     *        in: "query"
     *        description: "Room URL of the current virtual place"
     *        required: true
     *        type: "string"
     *     responses:
     *       302:
     *         description: Redirects the user to the profile screen of the admin
     */
    private profileCallback(): void {
        this.app.get("/profile-callback", async (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const query = validateQuery(
                req,
                res,
                z.object({
                    token: z.string(),
                    playUri: z.string(),
                })
            );
            if (query === undefined) {
                return;
            }
            const { token, playUri } = query;
            const authTokenData: AuthTokenData = jwtTokenManager.verifyJWTToken(token, false);
            if (authTokenData.accessToken == undefined) {
                throw Error("Token cannot be checked on OpenID connect provider");
            }
            await openIDClient.checkTokenAuth(authTokenData.accessToken);

            const accessToken = authTokenData.accessToken;
            //get login profile
            res.status(302);
            res.setHeader("Location", adminService.getProfileUrl(accessToken, playUri));
            res.send("");
            return;
        });
    }

    private logoutCallback(): void {
        /**
         * @openapi
         * /logout-callback:
         *   get:
         *     description: TODO
         *     parameters:
         *      - name: "token"
         *        in: "query"
         *        description: "todo"
         *        required: false
         *        type: "string"
         *     responses:
         *       200:
         *         description: TODO
         *
         */
        this.app.get("/logout-callback", (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            // if no playUri, redirect to front
            if (!req.cookies.playUri) {
                res.redirect(FRONT_URL);
                return;
            }

            // when user logout, redirect to playUri saved in cookie
            const logOutAdminUrl = new URL(req.cookies.playUri);
            res.clearCookie("playUri");
            res.redirect(logOutAdminUrl.toString());
            return;
        });
    }

    private logoutUser(): void {
        /**
         * @openapi
         * /logout:
         *   get:
         *     description: TODO
         *     responses:
         *       302:
         *         description: Redirects the user to the OpenID logout screen
         */
        this.app.get("/logout", async (req, res) => {
            debug(`AuthenticateController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const query = validateQuery(
                req,
                res,
                z.object({
                    playUri: z.string(),
                    token: z.string(),
                    redirect: z.string().optional(),
                })
            );
            if (query === undefined) {
                return;
            }

            const verifyDomainService_ = VerifyDomainService.get(await adminService.getCapabilities());
            const verifyDomainResult = await verifyDomainService_.verifyDomain(query.playUri);
            if (!verifyDomainResult) {
                res.status(403);
                res.send("Unauthorized domain in playUri");
                return;
            }

            // An empty token means the browser no longer holds a session (e.g. another tab already logged
            // out): there is nothing to revoke. Send the user back to the (domain-checked) world and ignore
            // `redirect`: without a verified token it must not become a way to bounce anyone to any site.
            if (query.token === "") {
                res.redirect(query.playUri);
                return;
            }

            const authTokenData: AuthTokenData = jwtTokenManager.verifyJWTToken(query.token, false);
            // Nothing remembered from a renewal may outlive the sign-out, not even one still running. Forgotten again
            // once the provider has revoked the tokens: a renewal that got in while it was revoking must not be kept.
            renewedTokenMemo.forgetPlayer(authTokenData.identifier);
            if (authTokenData.accessToken == undefined) {
                throw Error("Cannot log out, no access token found.");
            }
            try {
                // TODO: change that to use end session endpoint
                // Use post logout redirect and id token hint to redirect on the logut session endpoint of the OpenId provider
                // https://openid.net/specs/openid-connect-session-1_0.html#RPLogout
                await openIDClient.logoutUser(authTokenData.accessToken);
                if (authTokenData.refreshToken) {
                    await openIDClient.logoutUser(authTokenData.refreshToken);
                }
            } finally {
                renewedTokenMemo.forgetPlayer(authTokenData.identifier);
            }

            // if no redirect, redirect to playUri and connect user to the world
            // if the world is with authentication mandatory, the user will be redirected to the login screen
            // if the world is anonymous or with authentication optional, the user will be connected to the world
            if (!query.redirect) {
                res.redirect(query.playUri);
                return;
            }

            // save the playUri in cookie to redirect to the world after logout
            res.cookie("playUri", query.playUri, {
                httpOnly: true, // dont let browser javascript access cookie ever
                secure: req.secure, // only use cookie over https
                sameSite: req.secure ? "none" : "lax", // 'none' required for cross-site redirects, but only works with secure
            });
            res.redirect(query.redirect);
        });
    }
}
