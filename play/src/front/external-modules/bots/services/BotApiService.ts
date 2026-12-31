import { savedNearbyPage, type SavedNearbyItem } from "../../../Chat/Components/Room/Details/NearbySaved";
import type { BotAiOptions, BotData, BrickChange } from "../types";
import {
    readPermissions,
    readRule,
    type BotPermissions,
    type BotRule,
    type RuleAction,
    type RuleValue,
} from "../accessModel";
import { resolveCredentialUrl } from "../../admin-api/iframeAuth";
import { freshOrbitAccessToken, type GameTokenHolder } from "../../admin-api/orbitAccessToken";
import type { PushOverview, PushSettings } from "../../../Notification/Push/PushSettings";
import type { GuestChatLine } from "../../../Chat/Bricks/Brick";
import { ChatPusherSchema, type ChatPusher, type PushActivityReport } from "../../../Notification/Push/PushChat";
import { readBotUsage, type BotUsage, type UsageRange } from "../usageModel";
import {
    readAllowedMore,
    readBotToolSettings,
    readServerTools,
    type AllowedMore,
    type BotToolSettings,
    type Heading,
    type ServerTools,
    type Setting,
} from "../toolsModel";
import {
    readBotVoice,
    readHello,
    readVoiceChoices,
    type BotVoice,
    type FullVoiceProfile,
    type TypedVoice,
    type VoiceChoice,
    type VoiceListPart,
} from "../voiceModel";
import { classifySummonFailure, type SummonResult } from "./summonFailure";
import { classifyCallFailure, type CallResult } from "./callFailure";

interface AuthError extends Error {
    isAuthError: boolean;
    isSessionExpired: boolean;
    status?: number;
}

const SESSION_KEY = "orbit_admin_session_v2";
const SESSION_EXPIRES_KEY = "orbit_admin_session_v2_expires";
const OPAQUE_SESSION_PATTERN = /^orb_sess_v2_[0-9a-f]{64}$/;
/** How long the game waits to learn whether Summon is allowed before it shows the button anyway */
const ACCESS_CHECK_TIMEOUT_MS = 3000;
/** How long a read or change of who may use a bot waits for Orbit before it counts as failed */
const PERMISSIONS_TIMEOUT_MS = 20000;
/** How long "Hear <bot> say hello" waits for the bot to write its hello and the voice to speak it */
const HELLO_TIMEOUT_MS = 60000;
/** How long a lookup of bot states waits before it counts as failed (and is asked again on the next look) */
const DM_STATUS_TIMEOUT_MS = 10000;
// A guest's answer from the Brick for guests: writing it can take a while; past this it is not coming, and the next turn goes on.
// The bot server never lets the model take longer than 90 s for one (GUEST_REPLY_CEILING_MS), and this leaves room for its calls to Orbit.
const GUEST_REPLY_TIMEOUT_MS = 130000;
/** How long a device waits to be told who makes a chat (#1995) before it opens the chat the way it always did */
const DIRECT_CHAT_TIMEOUT_MS = 5000;
/** How long the exchange of the sign-in for an Orbit session may take, answer and body: past this it is no session, and the next call asks again */
const SESSION_EXCHANGE_MS = 15_000;
/** How long a change to one of the person's Bricks may take before it counts as failed, so no switch or button hangs. */
const BRICK_WRITE_TIMEOUT_MS = 20_000;
/**
 * The header a control of a computer job carries its own id in (GPT's sixth answer, finding 4): Orbit does that control once per id and answers a repeat with what it did the first
 * time, so a tap whose request is sent again (the sign-in was renewed in the middle of it) pauses once, cancels once and makes one note.
 */
export const COMPUTER_COMMAND_HEADER = "X-Computer-Command";
/** The shape Orbit takes for a control's id: anything else is left off rather than sent as a bad id. */
const COMMAND_ID_SHAPE = /^[A-Za-z0-9_-]{8,64}$/;

/** The header of one control's id, when there is one to send. */
const commandHeader = (commandId: string | undefined): { headers?: Record<string, string> } =>
    commandId && COMMAND_ID_SHAPE.test(commandId) ? { headers: { [COMPUTER_COMMAND_HEADER]: commandId } } : {};

export function isOrbitSessionResponse(value: unknown): value is { version: 2; sessionId: string; expiresAt: number } {
    if (!value || typeof value !== "object") return false;
    const response = value as { version?: unknown; sessionId?: unknown; expiresAt?: unknown };
    return (
        response.version === 2 &&
        typeof response.sessionId === "string" &&
        OPAQUE_SESSION_PATTERN.test(response.sessionId) &&
        typeof response.expiresAt === "number" &&
        Number.isFinite(response.expiresAt)
    );
}

/** The shape the bot page reads without a guard: the key list and whether Universe AI is offered. Anything else is "no answer". */
export function isBotAiOptions(data: unknown): data is BotAiOptions {
    if (typeof data !== "object" || data === null) return false;
    const answer = data as Partial<BotAiOptions>;
    return Array.isArray(answer.keys) && typeof answer.universeAi?.available === "boolean";
}

/** Only the id and name of each of the player's own AI keys, which is all the bot page needs (#1375). */
export function myAiKeyNames(data: unknown): Array<{ id: string; name: string }> | null {
    if (typeof data !== "object" || data === null) return null;
    const keys = (data as { keys?: unknown }).keys;
    if (!Array.isArray(keys)) return null;
    return keys.flatMap((key: unknown) => {
        if (typeof key !== "object" || key === null) return [];
        const { id, name } = key as { id?: unknown; name?: unknown };
        return typeof id === "string" && typeof name === "string" ? [{ id, name }] : [];
    });
}

export interface CreateBotDto {
    roomId: string;
    name: string;
    description?: string;
    characterTextureId?: string;
    enabled?: boolean;
    behaviorType: "idle" | "patrol" | "social";
    behaviorConfig: BotData["behaviorConfig"];
    chatInstructions?: string;
    aiProviderRef?: string;
    /** "Patience": how long the bot waits for a tool to answer, in seconds; null = the bot server's default */
    toolTimeoutSeconds?: number | null;
    /** "Longest reply" and "Steps in one reply", lower than the key's (Orbit #666); null follows the key */
    maxReplyTokens?: number | null;
    maxSteps?: number | null;
    /** The companion (pet) that walks with the bot: a companion texture id, or null for none */
    companionTextureId?: string | null;
}

/** Bot chat telemetry of one bot: on unless the bot or its universe turned it off. The universe's choice locks the switch. */
export interface BotTelemetry {
    universeHides: boolean;
    on: boolean;
}

function readTelemetry(value: unknown): BotTelemetry {
    const answer = value as { universeHides?: unknown; hidden?: unknown } | null;
    if (!answer || typeof answer.universeHides !== "boolean" || typeof answer.hidden !== "boolean") {
        throw new Error("Orbit answered with something the game does not understand");
    }
    return { universeHides: answer.universeHides, on: !answer.hidden };
}

export interface UpdateBotDto extends Partial<CreateBotDto> {
    id: string;
}

/** What the bot server says to "may I?": yes, no with the owner's line, or not known (`signIn`: sign in again first) */
type BotAccessAnswer = { allowed: true } | { allowed: false; reason: string } | { allowed: null; signIn?: true };

/** The membership button on a player's card, as Orbit names it. */
export interface MembershipButton {
    kind: "membership" | "pending" | "roles";
    label: string;
}

/** A random name for this page load: letters, digits and dashes, long enough never to meet another. */
function randomPageLoadId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export class BotApiService {
    private accessToken: string | null = null;
    /** The game's token this service signs in with; renewed in place when its OIDC access token runs out. */
    private gameToken: GameTokenHolder | null = null;
    private adminUrl: string | null = null;
    /** Set up by a room yet: until then a missing Orbit address says nothing about the server */
    private initialized = false;
    private roomId: string | null = null;
    // When the game saw the player come into this room: sent with each Brick sync so Orbit can tell a late sync from a room they left
    private enteredRoomAt: number | null = null;
    // Which page load of the game says so: Orbit compares these times only when the same one said both, since another device has a clock of its own
    private readonly pageLoadId: string = randomPageLoadId();
    private botServerUrl: string | null = null;
    private sessionTokenPromise: Promise<string | null> | null = null; // Cache login attempt to avoid multiple simultaneous calls
    private readonly initializeListeners = new Set<() => void>();
    private readonly identityListeners = new Set<() => void>();

    /**
     * Initialize the API service with extension options
     * @returns true if roomId changed (useful for detecting room navigation)
     */
    initialize(
        userAccessToken: string | null,
        adminUrl: string | undefined,
        roomId: string,
        botServerUrl?: string
    ): boolean {
        const roomIdChanged = this.roomId !== null && this.roomId !== roomId;
        this.initialized = true;
        const previousAdminUrl = this.adminUrl;
        let identityChanged = false;
        const nextAccessToken = this.getAccessTokenFromJwt(userAccessToken);
        if (this.accessToken !== nextAccessToken) {
            this.clearSessionCache();
            this.sessionTokenPromise = null;
            this.resetTimeZoneKept();
            identityChanged = true;
        }
        this.accessToken = nextAccessToken;
        if (!userAccessToken) this.gameToken = null;
        else if (this.gameToken?.userAccessToken === userAccessToken) this.gameToken.roomId = roomId;
        else this.gameToken = { userAccessToken, roomId };

        try {
            this.adminUrl = adminUrl ? resolveCredentialUrl(adminUrl, window.location.href).origin : null;
        } catch (error) {
            console.error("[BotApiService] Refusing insecure Admin credential target:", error);
            this.adminUrl = null;
        }
        if (this.adminUrl !== previousAdminUrl) {
            this.clearSessionCache();
            this.sessionTokenPromise = null;
            this.resetTimeZoneKept();
            identityChanged = true;
        }
        if (identityChanged) {
            // Another account or Orbit: the looking after of a Brick's visit was for the one before, and its checks would speak with
            // the credentials of the one now. One for the same account, Orbit and room goes on
            this.stopVisitRecheck();
            this.identityListeners.forEach((listener) => listener());
        }

        try {
            this.botServerUrl = resolveCredentialUrl(
                botServerUrl || "http://bot-server.workadventure.localhost",
                window.location.href
            ).origin;
        } catch (error) {
            console.error("[BotApiService] Refusing insecure bot-server credential target:", error);
            this.botServerUrl = null;
        }
        if (this.roomId !== roomId) {
            this.enteredRoomAt = Date.now();
            // The Brick of the room before is not this room's to look after: a room entered again starts its own sync
            this.stopVisitRecheck();
        }
        this.roomId = roomId;
        this.initializeListeners.forEach((listener) => listener());
        return roomIdChanged;
    }

    /** Called after each initialize(): what waited to know the player's account can go on. Returns how to stop. */
    onInitialize(listener: () => void): () => void {
        this.initializeListeners.add(listener);
        return () => this.initializeListeners.delete(listener);
    }

    /** Called when initialize() moved to another account or another Orbit: what was kept for the one before must go. Returns how to stop. */
    onIdentityChange(listener: () => void): () => void {
        this.identityListeners.add(listener);
        return () => this.identityListeners.delete(listener);
    }

    /**
     * The bot server this service sends credentials to: null when the address was refused as unsafe. Anything that
     * sends the player's tokens to the bot server must use this, never the raw setting.
     */
    getBotServerUrl(): string | null {
        return this.botServerUrl;
    }

    /**
     * Get the current roomId
     */
    getRoomId(): string | null {
        return this.roomId;
    }

    /**
     * Check if the service is initialized
     */
    isInitialized(): boolean {
        // Service is initialized if we have adminUrl and roomId
        // Authentication can be via session token OR accessToken
        return !!(this.adminUrl && this.roomId);
    }

    /**
     * Get the opaque Admin API session from this tab's sessionStorage.
     */
    /** The saved Orbit session while it has not run out yet, however soon it will. */
    private unexpiredSessionToken(): string | null {
        if (typeof sessionStorage === "undefined") return null;
        const sessionToken = sessionStorage.getItem(SESSION_KEY);
        const expiresAt = parseInt(sessionStorage.getItem(SESSION_EXPIRES_KEY) ?? "", 10);
        if (!sessionToken || !OPAQUE_SESSION_PATTERN.test(sessionToken) || !(expiresAt > Date.now())) return null;
        return sessionToken;
    }

    private async getAdminApiSessionToken(): Promise<string | null> {
        if (typeof window === "undefined" || typeof sessionStorage === "undefined") {
            return null;
        }

        // Remove credentials created by the legacy URL/base64 implementation.
        localStorage.removeItem("admin_session_token");
        localStorage.removeItem("admin_session_token_expires_at");
        localStorage.removeItem("admin_session_id");

        const sessionToken = sessionStorage.getItem(SESSION_KEY);
        const expiresAtStr = sessionStorage.getItem(SESSION_EXPIRES_KEY);

        if (sessionToken && OPAQUE_SESSION_PATTERN.test(sessionToken) && expiresAtStr) {
            const expirationTime = parseInt(expiresAtStr, 10);
            const now = Date.now();

            // If token expires in more than 5 minutes, use it
            // Otherwise, refresh proactively
            if (expirationTime > now + 5 * 60 * 1000) {
                return sessionToken;
            }

            // Token expires soon or is expired - clear it and fetch new one
            sessionStorage.removeItem(SESSION_KEY);
            sessionStorage.removeItem(SESSION_EXPIRES_KEY);
        }
        sessionStorage.removeItem(SESSION_KEY);
        sessionStorage.removeItem(SESSION_EXPIRES_KEY);

        // No valid token found - fetch new one from Admin API
        if (this.accessToken && this.adminUrl) {
            // Use cached promise if login is already in progress
            if (this.sessionTokenPromise) {
                return this.sessionTokenPromise;
            }

            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.log("[BotApiService] Fetching new session token from Admin API");
            }
            const loginAttempt = this.fetchSessionTokenFromAdminApi();
            this.sessionTokenPromise = loginAttempt;
            try {
                return await loginAttempt;
            } finally {
                // Only the attempt that is still the cached one is let go: a newer one is not touched
                if (this.sessionTokenPromise === loginAttempt) {
                    this.sessionTokenPromise = null;
                }
            }
        }

        return null;
    }

    /**
     * Fetch session token from Admin API /api/auth/session endpoint
     * Uses OIDC accessToken in Authorization header, renewed first when it has run out. If Orbit refuses it anyway,
     * renews it once more (forced) and tries again.
     */
    private async fetchSessionTokenFromAdminApi(): Promise<string | null> {
        if (!this.adminUrl || !this.accessToken) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.warn("[BotApiService] Cannot fetch session token: missing adminUrl or accessToken");
            }
            return null;
        }

        const accessToken = await this.freshAccessToken(false);
        if (!accessToken) return null;
        const session = await this.exchangeForOrbitSession(accessToken);
        if (session !== "refused") return session;

        // Orbit refused the access token (run out, or revoked early): renew it through the refresh token and retry.
        const renewed = await this.freshAccessToken(true);
        if (!renewed || renewed === accessToken) return null;
        const retried = await this.exchangeForOrbitSession(renewed);
        return retried === "refused" ? null : retried;
    }

    /**
     * The OIDC access token to exchange for an Orbit session. The one captured when the room loaded lasts an hour
     * or so; this renews it through the pusher's /me (shared with Orbit's own sign-in) when it has run out.
     */
    private async freshAccessToken(force: boolean): Promise<string | null> {
        const holder = this.gameToken;
        if (!holder) return this.accessToken;
        const accessToken = await freshOrbitAccessToken(holder, force, () => this.gameToken === holder);
        if (!accessToken || this.gameToken !== holder) return null;
        // Same player, renewed token: an Orbit session already cached is still theirs.
        this.accessToken = accessToken;
        return accessToken;
    }

    /** Exchanges an OIDC access token for an opaque Orbit session; "refused" when Orbit says the token is bad. */
    private async exchangeForOrbitSession(accessToken: string): Promise<string | null | "refused"> {
        const adminUrl = this.adminUrl;
        if (!adminUrl) return null;

        // The exchange is shared by every caller that waits for the sign-in, so it has a deadline of its own that covers the answer and
        // its body: one that never answers ends as "no session" for all of them, and the next call asks again
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), SESSION_EXCHANGE_MS);
        try {
            const response = await fetch(`${adminUrl}/api/auth/session`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                },
                credentials: "omit",
                signal: stop.signal,
            });

            if (!response.ok) {
                const errorText = await response.text();
                if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                    console.warn(
                        `[BotApiService] Failed to fetch session token: ${response.status} ${response.statusText}`,
                        errorText
                    );
                }
                return response.status === 401 ? "refused" : null;
            }

            const data = await response.json();

            if (!isOrbitSessionResponse(data)) {
                if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                    console.warn("[BotApiService] Session token not found in response");
                }
                return null;
            }

            // The authenticated user or Admin origin changed while the exchange
            // was in flight. Never cache or return the previous identity's session.
            if (this.accessToken !== accessToken || this.adminUrl !== adminUrl) {
                return null;
            }

            sessionStorage.setItem(SESSION_KEY, data.sessionId);
            sessionStorage.setItem(SESSION_EXPIRES_KEY, data.expiresAt.toString());

            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.log("[BotApiService] Session token fetched and cached successfully");
            }
            return data.sessionId;
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error fetching session token from Admin API:", error);
            }
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    private clearSessionCache(): void {
        if (typeof sessionStorage === "undefined") return;
        sessionStorage.removeItem(SESSION_KEY);
        sessionStorage.removeItem(SESSION_EXPIRES_KEY);
    }

    /**
     * Extract OIDC access token from JWT (same pattern as admin-api module)
     */
    private getAccessTokenFromJwt(jwtToken: string | null): string | null {
        if (!jwtToken) {
            return null;
        }
        try {
            const base64Url = jwtToken.split(".")[1];
            const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
            const jsonPayload = decodeURIComponent(
                atob(base64)
                    .split("")
                    .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
                    .join("")
            );
            const payload = JSON.parse(jsonPayload);
            return payload.accessToken || null;
        } catch (e) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error parsing JWT:", e);
            }
            return null;
        }
    }

    /** What Orbit said when it refused a call: the words, and the parts a caller may act on */
    private async readRefusal(response: Response): Promise<{
        status: number;
        message: string;
        isSessionExpired: boolean;
        code?: string;
        reason?: string;
        place?: string;
        retryAt?: string;
    }> {
        const errorText = await response.text();
        let message = `API error: ${response.status}`;
        let isSessionExpired = false;
        let code: string | undefined;
        let reason: string | undefined;
        let place: string | undefined;
        let retryAt: string | undefined;

        try {
            const errorJson = JSON.parse(errorText);
            message = errorJson.message || errorJson.error || message;
            // Orbit's newer refusals carry the word in `error` ({ error: "invalid_url", message: "plain words" }): read both
            code =
                typeof errorJson.code === "string"
                    ? errorJson.code
                    : typeof errorJson.error === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(errorJson.error)
                    ? errorJson.error
                    : undefined;
            // Why a Brick's visit was refused, and in which place (#2005): `lives_in` names the room it lives in
            reason = typeof errorJson.reason === "string" ? errorJson.reason : undefined;
            place = typeof errorJson.place === "string" ? errorJson.place : undefined;
            // When a person over "New Bricks per hour" can make another (ISO time)
            retryAt = typeof errorJson.retryAt === "string" ? errorJson.retryAt : undefined;
            // Check if it's a session expiration error
            if (
                message.toLowerCase().includes("session expired") ||
                message.toLowerCase().includes("session invalid")
            ) {
                isSessionExpired = true;
            }
        } catch {
            message = errorText || message;
        }
        return { status: response.status, message, isSessionExpired, code, reason, place, retryAt };
    }

    private refusalError(refusal: {
        status: number;
        message: string;
        code?: string;
        reason?: string;
        place?: string;
        retryAt?: string;
    }): Error {
        const error = new Error(refusal.message) as Error & {
            status?: number;
            code?: string;
            reason?: string;
            place?: string;
            retryAt?: string;
        };
        error.status = refusal.status;
        // What Orbit calls this refusal, for a caller that acts on more than the words (a speech server that lists no voices)
        if (refusal.code !== undefined) error.code = refusal.code;
        if (refusal.reason !== undefined) error.reason = refusal.reason;
        if (refusal.place !== undefined) error.place = refusal.place;
        if (refusal.retryAt !== undefined) error.retryAt = refusal.retryAt;
        return error;
    }

    /**
     * Make authenticated API request
     * Uses only an opaque Admin API session in the Authorization header.
     */
    private async fetch(endpoint: string, options: RequestInit = {}): Promise<Response> {
        if (!this.adminUrl) {
            throw new Error("BotApiService not initialized. Missing adminUrl.");
        }

        // Which Orbit and account this request started with: when the game moves to another one while it is on its way, a 401 is not
        // answered by asking the new one for a session and sending the same request there (#2006)
        const startedWith = this.timeZoneGeneration;
        // The Orbit it is for is taken now, before anything is waited for: a session lookup that ends after the game moved to another
        // Orbit never sends this request there, nor with a session of the other account
        const origin = this.adminUrl;

        // Try to get Admin API session token first (async - may fetch new one if missing/expired). A keepalive
        // request goes out while the page closes, when renewing first would be cut off: it takes the session as it
        // is while that still works.
        const sessionToken =
            (options.keepalive ? this.unexpiredSessionToken() : null) ?? (await this.getAdminApiSessionToken());

        if (startedWith !== this.timeZoneGeneration || origin !== this.adminUrl) {
            throw new Error("The game moved to another Orbit or account before this request went out.");
        }

        const url = `${origin}${endpoint}`;

        // Build headers
        const headers: Record<string, string> = {
            ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
            ...(options.headers as Record<string, string>),
        };
        if (sessionToken) {
            headers.Authorization = `Bearer ${sessionToken}`;
        } else {
            throw new Error("BotApiService not initialized. Missing Orbit session.");
        }

        const response = await fetch(url, {
            ...options,
            headers,
        });

        if (!response.ok) {
            const refusal = await this.readRefusal(response);

            // If 401 and we were using session token, clear it and try to refresh
            // Only for the Orbit and account the request started with: the cache now belongs to the one the game is on, and the
            // request (its body may carry credentials) goes nowhere else
            if (response.status === 401 && sessionToken && startedWith === this.timeZoneGeneration) {
                if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                    console.warn("[BotApiService] Session token may be expired, clearing cache and refreshing");
                }
                sessionStorage.removeItem(SESSION_KEY);
                sessionStorage.removeItem(SESSION_EXPIRES_KEY);

                // If we have accessToken, try to fetch a new session token and retry
                if (this.accessToken) {
                    const newToken = await this.fetchSessionTokenFromAdminApi();
                    // Asking for the session took time too: the game may have moved on meanwhile, and the request goes back only to the Orbit it
                    // started with (the url it was first sent to), never to the one the game is on now
                    if (newToken && startedWith === this.timeZoneGeneration) {
                        const retryUrl = url;
                        const retryHeaders = { ...headers, Authorization: `Bearer ${newToken}` };

                        const retryResponse = await fetch(retryUrl, {
                            ...options,
                            headers: retryHeaders,
                        });

                        if (retryResponse.ok) {
                            return retryResponse;
                        }
                        // The renewed session was taken and Orbit gave its own answer (a 409 for a repeated request key, say):
                        // that is the answer, not "your session has expired"
                        if (retryResponse.status !== 401) {
                            throw this.refusalError(await this.readRefusal(retryResponse));
                        }
                    }
                }
            }

            // Create a more specific error for session expiration
            if (refusal.isSessionExpired || response.status === 401) {
                const authError = new Error(
                    sessionToken
                        ? "Your session has expired. Please re-authenticate to continue managing Bricks."
                        : "Authentication failed. Please ensure you are logged in."
                ) as AuthError;
                authError.isAuthError = true;
                authError.isSessionExpired = refusal.isSessionExpired;
                authError.status = response.status;
                throw authError;
            }

            throw this.refusalError(refusal);
        }

        return response;
    }

    private timeZoneKept = false;
    private timeZoneTries = 0;
    private timeZoneSending = false;

    /**
     * Counts the times `initialize()` moved to another Orbit or account: an answer that belongs to an older count says
     * nothing about the current one. A token renewed in the middle of a send does not change it. A request that was on its way when
     * the count changed is not sent again to the new Orbit with the new session.
     */
    private timeZoneGeneration = 0;

    private resetTimeZoneKept(): void {
        this.timeZoneGeneration++;
        this.timeZoneKept = false;
        this.timeZoneTries = 0;
        this.timeZoneSending = false;
        // The language is kept for the same Orbit and account as the time zone, and is sent again to the next one
        this.languageKept = null;
        this.languageTries = 0;
        this.languageSending = false;
        this.languageSendFailed = false;
    }

    /** The language Orbit is known to hold, the one the game is in now and how often it has been sent. */
    private languageKept: string | null = null;
    private languageWanted: string | null = null;
    private languageTries = 0;
    private languageSending = false;
    /** A send failed: it may still reach Orbit after a later one, so the next one Orbit takes is sent once more. */
    private languageSendFailed = false;

    /**
     * Tells Orbit the language this player's game is in (preference `language`), so what Orbit writes for them where the
     * game cannot (the Home page on a Brick's computer, SB-145) is in it. Sent once for a language and again when the
     * player changes it, three tries at most for each change, and never loudly: without it that page stays in English.
     */
    async keepLanguage(language: string | undefined): Promise<void> {
        if (!language || !this.adminUrl || !this.accessToken) return;
        // A change the player makes starts the three tries again; being asked for the same language does not
        if (language !== this.languageWanted) {
            this.languageWanted = language;
            this.languageTries = 0;
        }
        // One send at a time: a change made meanwhile goes out when this one has answered
        if (this.languageSending || language === this.languageKept || this.languageTries >= 3) return;
        // A reply can be lost after Orbit stored the language, so what it holds is not known until it says it took one
        this.languageKept = null;
        const generation = this.timeZoneGeneration;
        this.languageSending = true;
        this.languageTries++;
        try {
            await this.withDeadline("Orbit did not answer in time", BRICK_WRITE_TIMEOUT_MS, (signal) =>
                this.fetch("/api/me/preferences", {
                    method: "PUT",
                    body: JSON.stringify({ key: "language", value: language }),
                    signal,
                })
            );
            if (this.timeZoneGeneration === generation) {
                if (!this.languageSendFailed) this.languageKept = language;
                this.languageSendFailed = false;
            }
        } catch {
            // Not kept this time
            if (this.timeZoneGeneration === generation) this.languageSendFailed = true;
        }
        if (this.timeZoneGeneration !== generation) return;
        this.languageSending = false;
        if (this.languageWanted !== language) await this.keepLanguage(this.languageWanted ?? undefined);
    }

    /**
     * Tells Orbit the time zone this player's own device is in (preference `timeZone`), so a Brick reads "tomorrow at
     * 9" on their clock without ever asking where they are (game #2002). Once per page load for a signed-in player,
     * tried again on the next asks while it fails (a session still being set up), three times at most, and never
     * loudly: when it cannot be sent the Brick simply asks once.
     */
    async keepTimeZone(): Promise<void> {
        if (
            this.timeZoneKept ||
            this.timeZoneSending ||
            this.timeZoneTries >= 3 ||
            !this.adminUrl ||
            !this.accessToken
        ) {
            return;
        }
        let zone: string | undefined;
        try {
            zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        } catch {
            return;
        }
        if (typeof zone !== "string" || zone.length === 0 || zone.length > 64) return;
        const generation = this.timeZoneGeneration;
        this.timeZoneSending = true;
        this.timeZoneTries++;
        try {
            // With a deadline over the session lookup and the request both: one that never answers must not keep the slot for good
            await this.withDeadline("Orbit did not answer in time", BRICK_WRITE_TIMEOUT_MS, (signal) =>
                this.fetch("/api/me/preferences", {
                    method: "PUT",
                    body: JSON.stringify({ key: "timeZone", value: zone }),
                    signal,
                })
            );
            // An answer from an Orbit or an account the player has since left says nothing about the new one
            if (this.timeZoneGeneration === generation) this.timeZoneKept = true;
        } catch {
            // Not kept this time
        } finally {
            if (this.timeZoneGeneration === generation) this.timeZoneSending = false;
        }
    }

    /**
     * Takes back a note a Brick sent to the Universe team (mock "Brick reports inbox") with the key its message carries, within 24 hours.
     * "taken" also when it was taken back already; "too_late" past 24 hours; "failed" when Orbit could not be asked or did not know it.
     * Asked with no sign-in: a guest in the chat can take it back too, and the key is the proof.
     */
    async takeBackBrickReport(id: string, key: string): Promise<"taken" | "too_late" | "failed"> {
        const adminUrl = this.adminUrl;
        if (!adminUrl) return "failed";
        try {
            // The answer's body is read within the deadline too: headers that come with a body that never ends still fail in time
            const data = await this.withDeadline(
                "Orbit did not answer in time",
                BRICK_WRITE_TIMEOUT_MS,
                async (signal) => {
                    const response = await fetch(`${adminUrl}/api/me/brick-reports/take-back`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        credentials: "omit",
                        body: JSON.stringify({ id, key }),
                        signal,
                    });
                    return (await response.json()) as { takenBack?: unknown; reason?: unknown };
                }
            );
            if (data.takenBack === true) return "taken";
            return data.reason === "too_late" ? "too_late" : "failed";
        } catch {
            return "failed";
        }
    }

    /**
     * Sends the person's own words with a note a Brick sent to the Universe team, when they press Send on the exact words the chat
     * shows. Like Take it back, the key in the chat's message is the proof: no sign-in, so a guest can too. Orbit answers the words it
     * kept (cleaned the same way as what was shown).
     */
    async addBrickReportWords(
        id: string,
        key: string,
        words: string
    ): Promise<{ outcome: "sent"; words: string } | { outcome: "too_late" | "taken_back" | "failed" }> {
        const data = await this.brickReportCall<{ added?: unknown; words?: unknown; reason?: unknown }>("words", {
            id,
            key,
            words,
        });
        if (data?.added === true && typeof data.words === "string") return { outcome: "sent", words: data.words };
        if (data?.reason === "too_late" || data?.reason === "taken_back") return { outcome: data.reason };
        return { outcome: "failed" };
    }

    /** What became of a note (taken back on another device, words already sent), with its key alone. Null when Orbit could not say. */
    async brickReportStatus(
        id: string,
        key: string,
        language?: string
    ): Promise<{
        state: "live" | "taken_back" | "not_found";
        words: string;
        receipt?: {
            symptom?: "stale_job" | "start_failed" | "start_unknown" | "start_expired";
            reference: string;
            status: "new" | "working" | "fixed" | "not_a_problem";
            frequency: "recorded" | "recurring";
        };
    } | null> {
        const data = await this.brickReportCall<{
            state?: unknown;
            words?: unknown;
            receipt?: { symptom?: unknown; reference?: unknown; status?: unknown; frequency?: unknown };
        }>("status", { id, key }, language);
        if (data?.state !== "live" && data?.state !== "taken_back" && data?.state !== "not_found") return null;
        const basic = { state: data.state, words: typeof data.words === "string" ? data.words : "" } as const;
        const { reference, status, frequency, symptom } = data.receipt ?? {};
        if (
            data.state === "live" &&
            typeof reference === "string" &&
            /^RC-[A-F0-9]{8}$/.test(reference) &&
            (status === "new" || status === "working" || status === "fixed" || status === "not_a_problem") &&
            (frequency === "recorded" || frequency === "recurring")
        ) {
            const reason =
                symptom === "stale_job" ||
                symptom === "start_failed" ||
                symptom === "start_unknown" ||
                symptom === "start_expired"
                    ? symptom
                    : undefined;
            return { ...basic, receipt: { reference, status, frequency, symptom: reason } };
        }
        return basic;
    }

    /** One call to Orbit's note routes, with the key alone (no sign-in, no cookies). Null when Orbit can't be asked or did not answer. */
    private async brickReportCall<T>(
        route: "words" | "status",
        body: Record<string, string>,
        language?: string
    ): Promise<T | null> {
        const adminUrl = this.adminUrl;
        if (!adminUrl) return null;
        try {
            // The answer's body is read within the deadline too: headers that come with a body that never ends still fail in time
            return await this.withDeadline("Orbit did not answer in time", BRICK_WRITE_TIMEOUT_MS, async (signal) => {
                const response = await fetch(`${adminUrl}/api/me/brick-reports/${route}`, {
                    method: "POST",
                    // The language the game is shown in, so a later word about this report comes in it
                    headers: {
                        "Content-Type": "application/json",
                        ...(language ? { "Accept-Language": language } : {}),
                    },
                    credentials: "omit",
                    body: JSON.stringify(body),
                    signal,
                });
                if (!response.ok) return null;
                return (await response.json()) as T;
            });
        } catch {
            return null;
        }
    }

    /**
     * How many things in Orbit wait for this player's answer (pending invitations for now), for the count on the
     * Orbit button. Null when it can't be known: a guest, no Orbit, or Orbit didn't answer.
     */
    async getAttentionCount(): Promise<number | null> {
        if (!this.adminUrl || !this.accessToken) return null;
        try {
            const response = await this.fetch("/api/me/attention");
            const data = (await response.json()) as { count?: unknown };
            return typeof data.count === "number" && Number.isFinite(data.count) ? Math.max(0, data.count) : null;
        } catch {
            return null;
        }
    }

    /**
     * What the bot page offers under "Runs on" (#374): Universe AI and the viewer's own keys lent to this universe.
     * Pass the bot's id, or nothing (this room) for a bot not made yet. Null when Orbit can't say (an older Orbit, no
     * permission, offline): the page then keeps the provider list it always had.
     */
    async getBotAiOptions(target: { botId?: string; roomId?: string } = {}): Promise<BotAiOptions | null> {
        const roomId = target.roomId ?? this.roomId;
        const query = target.botId
            ? `botId=${encodeURIComponent(target.botId)}`
            : roomId
            ? `roomId=${encodeURIComponent(roomId)}`
            : null;
        if (!query) return null;
        try {
            const response = await this.fetch(`/api/me/bot-ai?${query}`);
            const data: unknown = await response.json();
            return isBotAiOptions(data) ? data : null;
        } catch {
            return null;
        }
    }

    /**
     * The player's own AI keys, lent anywhere or nowhere (#1375): the bot page uses them to say which keys aren't lent to
     * this universe yet. Null when Orbit can't say (offline, an older Orbit).
     */
    async getMyAiKeys(): Promise<Array<{ id: string; name: string }> | null> {
        try {
            const response = await this.fetch("/api/me/ai-keys");
            return myAiKeyNames(await response.json());
        } catch {
            return null;
        }
    }

    /**
     * A bot's voice for the people who manage it (Orbit #740, game #1668): on or off, the versions, the keys its maker
     * lent here, what Universe AI starts from and the server's voice limits. Throws when Orbit can't say.
     */
    async getBotVoice(botId: string): Promise<BotVoice> {
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/voice`, { signal });
            return this.voiceAnswer(await response.json());
        });
    }

    /**
     * Voice on or off for one bot. Answers with how it stands; a 409 says why it can't be turned on. Once Orbit has saved it,
     * the bot server is told to look at this room again: the voice tag is part of the bot's token, and the bot server only
     * reads Orbit when a player enters a room, so without this the bot keeps its old tag (no Voice button, no speech) until
     * someone walks back in.
     */
    async setBotVoiceEnabled(botId: string, enabled: boolean): Promise<BotVoice> {
        const answer = await this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/voice`, {
                method: "PUT",
                body: JSON.stringify({ enabled }),
                signal,
            });
            return this.voiceAnswer(await response.json());
        });
        // Not awaited: the bot reconnects on its own time and the switch must not wait for it. A failure here changes nothing
        // on the page (the saved choice is right and the next room entry brings the bot along), so it is only swallowed.
        void this.notifyRoomEnter().catch(() => undefined);
        return answer;
    }

    /**
     * Saves a finished voice profile as the next version the bot speaks with: the draft is replaced, then published
     * (the page has no draft of its own, every change is a version). Answers with how it stands.
     */
    async saveBotVoice(botId: string, profile: FullVoiceProfile): Promise<BotVoice> {
        return this.withPermissionsTimeout(async (signal) => {
            const base = `/api/bots/${encodeURIComponent(botId)}/voice`;
            await this.fetch(`${base}/draft`, { method: "PUT", body: JSON.stringify(profile), signal });
            const response = await this.fetch(`${base}/publish`, { method: "POST", body: "{}", signal });
            return this.voiceAnswer(await response.json());
        });
    }

    /** The bot speaks with an earlier version again. Answers with how it stands. */
    async rollbackBotVoice(botId: string, number: number): Promise<BotVoice> {
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/voice/rollback`, {
                method: "POST",
                body: JSON.stringify({ number }),
                signal,
            });
            return this.voiceAnswer(await response.json());
        });
    }

    /**
     * The speaking voices of one source, "universe-ai" or a lent key's id, from the voice company's free list. `talk` asks for a
     * talking model's voices instead, for a key that also speaks on its own (#1910).
     */
    async getBotVoices(botId: string, source: string, part: VoiceListPart = "speech"): Promise<VoiceChoice[]> {
        return this.withPermissionsTimeout(async (signal) => {
            const query = `part=${part}&source=${encodeURIComponent(source)}`;
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/voice/voices?${query}`, {
                signal,
            });
            const voices = readVoiceChoices(await response.json());
            if (!voices) throw new Error("Orbit answered with a voice list the game can't read.");
            return voices;
        });
    }

    /** A voice's sample that only Orbit can fetch (the company serves it with a key). The path is the list's own. */
    async getBotVoicePreview(path: string): Promise<Blob> {
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(path, { signal });
            return await response.blob();
        });
    }

    /**
     * "Hear <bot> say hello" (#1852): the bot writes a hello with its own brain and the voice worker speaks it once with the
     * voice and style it speaks with. Answers with the words and an address to play the audio from (the caller hands it back with
     * `revoke`, as for a sample). Throws the bot server's error, with its status and answer, when no hello could be made.
     */
    async sayBotHello(botId: string, locale: string, typed?: TypedVoice): Promise<{ text: string; url: string }> {
        const hello = await this.requestHello(botId, locale, typed);
        const bytes = Uint8Array.from(atob(hello.audio), (character) => character.charCodeAt(0));
        return { text: hello.text, url: URL.createObjectURL(new Blob([bytes], { type: hello.mime })) };
    }

    /**
     * Asks a speech server of the person's own whether it takes a voice name (#1874): the same hello as `sayBotHello`, with the
     * name typed and not saved yet, and nothing played. Resolves when audio came back (the name works); throws the bot server's
     * error, with its status and answer, when it did not.
     */
    async checkBotVoiceName(botId: string, locale: string, typed: TypedVoice): Promise<void> {
        await this.requestHello(botId, locale, typed);
    }

    private async requestHello(
        botId: string,
        locale: string,
        typed?: TypedVoice
    ): Promise<NonNullable<ReturnType<typeof readHello>>> {
        // Writing the hello and speaking it can take a while; past this it is not coming
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), HELLO_TIMEOUT_MS);
        let hello: ReturnType<typeof readHello>;
        try {
            const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(botId)}/voice/hello`, {
                method: "POST",
                body: JSON.stringify(
                    typed === undefined
                        ? { locale }
                        : { locale, voiceId: typed.voiceId, ...(typed.source ? { source: typed.source } : {}) }
                ),
                signal: stop.signal,
            });
            hello = readHello(await response.json());
        } finally {
            clearTimeout(timer);
        }
        if (!hello) throw new Error("The bot server answered with a hello the game can't read.");
        return hello;
    }

    /** "Check now" on a voice key that is Down: the next bot that needs it tries it without waiting. */
    async checkVoiceKey(keyId: string): Promise<boolean> {
        try {
            await this.withPermissionsTimeout((signal) =>
                this.fetch(`/api/me/voice-keys/${encodeURIComponent(keyId)}/check`, {
                    method: "POST",
                    body: "{}",
                    signal,
                })
            );
            return true;
        } catch {
            return false;
        }
    }

    /** The player's own voice keys with their company, lent or not (the page names a key that is no longer lent). */
    async getMyVoiceKeys(): Promise<Array<{ id: string; adapter: string }> | null> {
        try {
            const response = await this.fetch("/api/me/voice-keys");
            const data: unknown = await response.json();
            const keys = typeof data === "object" && data !== null ? (data as { keys?: unknown }).keys : undefined;
            if (!Array.isArray(keys)) return null;
            return keys.flatMap((key: unknown) => {
                const one = key as { id?: unknown; adapter?: unknown };
                return typeof one?.id === "string" && typeof one.adapter === "string"
                    ? [{ id: one.id, adapter: one.adapter }]
                    : [];
            });
        } catch {
            return null;
        }
    }

    private voiceAnswer(data: unknown): BotVoice {
        const voice = readBotVoice(data);
        if (!voice) throw new Error("Orbit answered with voice settings the game can't read.");
        return voice;
    }

    /**
     * Whether Orbit can send this player notifications (#863): the key a browser subscribes with, or null when there
     * is none (no Orbit on this server, or notifications are not set up there). Undefined when it can't be known: a
     * guest, or Orbit didn't answer.
     */
    async getPushPublicKey(): Promise<string | null | undefined> {
        if (!this.adminUrl) return this.orbitAnswer();
        if (!this.accessToken) return undefined;
        try {
            const response = await this.fetch("/api/me/push");
            const data = (await response.json()) as { publicKey?: unknown };
            if (data.publicKey === null) return null;
            return typeof data.publicKey === "string" && data.publicKey ? data.publicKey : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * No Orbit address: null (a server without Orbit) once a room has set this service up, or when the server has
     * none. Undefined (not known yet) while a room that has not set it up runs on a server with Orbit, so nothing
     * saved for this device is forgotten there.
     */
    private orbitAnswer(): null | undefined {
        // Read from the page's config directly: this service is also used where that config is not loaded
        const serverHasOrbit = typeof window !== "undefined" && !!window.env?.ADMIN_URL;
        return this.initialized || !serverHasOrbit ? null : undefined;
    }

    /** Saves this browser's push subscription for the player, under a name for Your devices. The device id, or null. */
    async registerPushDevice(subscription: PushSubscriptionJSON, label: string): Promise<string | null> {
        if (!this.adminUrl || !this.accessToken) return null;
        try {
            const response = await this.fetch("/api/me/push/devices", {
                method: "POST",
                body: JSON.stringify({ endpoint: subscription.endpoint, keys: subscription.keys, label }),
            });
            const data = (await response.json()) as { device?: { id?: unknown } };
            return typeof data.device?.id === "string" ? data.device.id : null;
        } catch {
            return null;
        }
    }

    /**
     * What Synapse needs (`pushers/set`) so direct messages reach this device while Universe is closed: Orbit's
     * gateway and the device's secret (#863). Null when Orbit has none for it.
     */
    async getChatPusher(deviceId: string): Promise<ChatPusher | null> {
        if (!this.adminUrl || !this.accessToken) return null;
        try {
            const response = await this.fetch(`/api/me/push/devices/${encodeURIComponent(deviceId)}/pusher`, {
                method: "POST",
            });
            const parsed = ChatPusherSchema.safeParse(((await response.json()) as { pusher?: unknown }).pusher);
            return parsed.success ? parsed.data : null;
        } catch {
            return null;
        }
    }

    /**
     * Where this tab is (#863): Universe in front or not, and the chat open there, so Orbit sends no notification for
     * what is already seen. `keepalive` for the last report of a page that is closing. True when Orbit has it.
     */
    async reportPushActivity(report: PushActivityReport, keepalive = false): Promise<boolean> {
        if (!this.adminUrl || !this.accessToken) return false;
        try {
            const response = await this.fetch("/api/me/push/activity", {
                method: "POST",
                body: JSON.stringify(report),
                keepalive,
            });
            return response.ok;
        } catch {
            return false;
        }
    }

    /**
     * Everything Settings > Notifications shows. Null when this server has no Orbit, so nothing is sent while Universe
     * is closed; undefined when Orbit can't be reached.
     */
    async getPushOverview(): Promise<PushOverview | null | undefined> {
        if (!this.adminUrl) return this.orbitAnswer();
        if (!this.accessToken) return undefined;
        try {
            const response = await this.fetch("/api/me/push");
            if (!response.ok) return undefined;
            const data = (await response.json()) as Partial<PushOverview>;
            if (!data.settings || !Array.isArray(data.devices)) return undefined;
            return { publicKey: data.publicKey ?? null, settings: data.settings, devices: data.devices };
        } catch {
            return undefined;
        }
    }

    /** Changes some notification settings. All of them as saved, or undefined when Orbit refused or can't be reached. */
    async updatePushSettings(change: Partial<PushSettings>): Promise<PushSettings | undefined> {
        if (!this.adminUrl || !this.accessToken) return undefined;
        try {
            // Settings queues its saves one after another: one that hangs gives up rather than hold back the rest
            return await this.withPermissionsTimeout(async (signal) => {
                const response = await this.fetch("/api/me/push/settings", {
                    method: "PATCH",
                    body: JSON.stringify(change),
                    signal,
                });
                if (!response.ok) return undefined;
                const data = (await response.json()) as { settings?: PushSettings };
                return data.settings;
            });
        } catch {
            return undefined;
        }
    }

    /** A device's own switch in Orbit. True when saved. */
    async setPushDeviceEnabled(deviceId: string, enabled: boolean): Promise<boolean> {
        if (!this.adminUrl || !this.accessToken) return false;
        try {
            const response = await this.fetch(`/api/me/push/devices/${encodeURIComponent(deviceId)}`, {
                method: "PATCH",
                body: JSON.stringify({ enabled }),
            });
            return response.ok;
        } catch {
            return false;
        }
    }

    /**
     * Remove in Your devices. True when it is gone, including when it already was. `keepalive` on the way out of the
     * account: it goes on the saved Orbit session and outlives the page.
     */
    async removePushDevice(deviceId: string, keepalive = false): Promise<boolean> {
        if (!this.adminUrl || !this.accessToken) return false;
        try {
            const response = await this.fetch(`/api/me/push/devices/${encodeURIComponent(deviceId)}`, {
                method: "DELETE",
                keepalive,
            });
            return response.ok;
        } catch (error) {
            // Orbit answers 404 for a device it already removed, and the fetch throws on it
            return (error as { status?: number }).status === 404;
        }
    }

    /**
     * Whether what is shared in the nearby chat can be kept on this player's account (#1424): only when signed in to an
     * Orbit. A guest keeps nothing.
     */
    canKeepNearbyShared(): boolean {
        return this.adminUrl !== null && this.accessToken !== null;
    }

    /** Keeps these nearby chat items on the player's account (#1424). False when they couldn't be kept. */
    async saveNearbyShared(items: SavedNearbyItem[]): Promise<boolean> {
        if (!this.canKeepNearbyShared() || items.length === 0) return false;
        try {
            const response = await this.fetch("/api/me/nearby-shared", {
                method: "POST",
                body: JSON.stringify({ items }),
            });
            return response.ok;
        } catch {
            return false;
        }
    }

    /**
     * One page of what the player's nearby chats shared, newest first (#1424), and the cursor of the older page. With
     * `person`, only what that person sent the player and what the player sent while they were there (#1615); their
     * name also finds what they sent before items named their chat account. Null when it can't be known: a guest, no
     * Orbit, an older Orbit, or Orbit didn't answer.
     */
    async getNearbyShared(
        cursor?: string,
        person?: { chatId: string; name?: string }
    ): Promise<{ items: SavedNearbyItem[]; next: string | null } | null> {
        if (!this.canKeepNearbyShared()) return null;
        try {
            return await this.withPermissionsTimeout(async (signal) => {
                const params = new URLSearchParams();
                if (cursor) params.set("cursor", cursor);
                if (person) {
                    params.set("with", person.chatId);
                    const name = person.name?.trim().slice(0, 100);
                    if (name) params.set("name", name);
                }
                const query = params.toString();
                const response = await this.fetch(`/api/me/nearby-shared${query ? `?${query}` : ""}`, { signal });
                if (!response.ok) return null;
                return savedNearbyPage(await response.json(), person !== undefined);
            });
        } catch {
            return null;
        }
    }

    /**
     * What the membership button on another player's card says for this player, in the universe of the current room:
     * Give membership, Pending invite, Roles or Membership. Null when Orbit says there is none, and when it can't be
     * known: no Orbit, or Orbit didn't answer.
     */
    async getMembershipButton(userUuid: string): Promise<MembershipButton | null> {
        if (!this.adminUrl || !this.accessToken || !this.roomId) return null;
        try {
            const response = await this.fetch(
                `/api/me/membership-button?roomId=${encodeURIComponent(this.roomId)}&userUuid=${encodeURIComponent(
                    userUuid
                )}`
            );
            const data = (await response.json()) as { button?: { kind?: unknown; label?: unknown } | null };
            const button = data.button;
            if (!button || typeof button.label !== "string" || !button.label) return null;
            const kind = button.kind;
            if (kind !== "membership" && kind !== "pending" && kind !== "roles") return null;
            return { kind, label: button.label };
        } catch {
            return null;
        }
    }

    /**
     * List all bots for the current room
     */
    async listBots(roomId?: string): Promise<BotData[]> {
        const id = roomId || this.roomId;
        if (!id) {
            throw new Error("roomId is required");
        }

        const response = await this.fetch(`/api/bots?roomId=${encodeURIComponent(id)}`);
        const data = await response.json();
        return Array.isArray(data) ? data : [];
    }

    /**
     * Get a single bot by ID
     */
    async getBot(id: string): Promise<BotData> {
        const response = await this.fetch(`/api/bots/${id}`);
        return response.json();
    }

    /**
     * Create a new bot
     */
    async createBot(botData: CreateBotDto): Promise<BotData> {
        const payload = {
            ...botData,
            roomId: botData.roomId || this.roomId,
        };

        const response = await this.fetch("/api/bots", {
            method: "POST",
            body: JSON.stringify(payload),
        });

        return response.json();
    }

    /**
     * Update an existing bot
     * Calls bot server API which handles both saving to Admin API and updating running bot
     */
    async updateBot(id: string, botData: Partial<CreateBotDto>): Promise<BotData> {
        // Call bot server API - it handles saving to Admin API AND updating running bot
        const response = await this.fetchBotServer(`/api/bots/${id}`, {
            method: "PUT",
            body: JSON.stringify(botData),
        });

        return response.json();
    }

    /**
     * Each bot's state for direct messages (online, resting, unready, gone), for the chat header and People list.
     * Null when the bot server can't say (not signed in, direct messages off, unreachable, or stalled): one lookup
     * runs at a time, so one that hung would hold back every later state.
     */
    async getDmStatus(botIds: string[]): Promise<Record<string, string> | null> {
        if (!this.botServerUrl || botIds.length === 0) return null;
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Raced as well as aborted: the Orbit sign-in that comes first in a request does not listen for the abort
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => {
                stop.abort();
                resolve(null);
            }, DM_STATUS_TIMEOUT_MS);
        });
        const asking = (async () => {
            try {
                const response = await this.fetchBotServer(
                    `/api/bots/dm-status?ids=${botIds.map(encodeURIComponent).join(",")}`,
                    { signal: stop.signal }
                );
                const data = (await response.json()) as { bots?: Record<string, string> };
                return data.bots ?? null;
            } catch {
                return null;
            }
        })();
        return Promise.race([asking, late]).finally(() => {
            clearTimeout(timer);
        });
    }

    /**
     * Orbit's live view (who is where, as you may see it), for the "Now in" on a person's profile in a direct message.
     * Null when signed out, on no answer in time, or on any error: the profile then just doesn't say.
     */
    async getLiveView(): Promise<unknown> {
        if (!this.adminUrl) return null;
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Raced as well as aborted: a sign-in renewed on the way does not listen for the abort
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => {
                stop.abort();
                resolve(null);
            }, DM_STATUS_TIMEOUT_MS);
        });
        const asking = (async () => {
            try {
                return (await (await this.fetch("/api/live", { signal: stop.signal })).json()) as unknown;
            } catch {
                return null;
            }
        })();
        return Promise.race([asking, late]).finally(() => {
            clearTimeout(timer);
        });
    }

    /**
     * The universes someone owns, the worlds they are in and the worlds you are both members of, as Orbit lets you
     * see them. Null when signed out, on no answer in time, or on any error: the profile then just doesn't say.
     */
    async getPersonPlaces(uuid: string): Promise<unknown> {
        if (!this.adminUrl) return null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), DM_STATUS_TIMEOUT_MS);
        });
        const asking = (async () => {
            try {
                const response = await this.fetch(`/api/me/people/${encodeURIComponent(uuid)}/places`);
                return (await response.json()) as unknown;
            } catch {
                return null;
            }
        })();
        try {
            return await Promise.race([asking, late]);
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * What Orbit lets this person see of a room, for the card of a room link sent in chat: asked with their sign-in, or
     * as a guest without one. Undefined when there is no Orbit, no answer in time or any error.
     */
    async getRoomCard(path: string): Promise<unknown> {
        if (!this.adminUrl) return undefined;
        const endpoint = `/api/room-card?path=${encodeURIComponent(path)}`;
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<undefined>((resolve) => {
            timer = setTimeout(() => {
                stop.abort();
                resolve(undefined);
            }, DM_STATUS_TIMEOUT_MS);
        });
        const asking = (async () => {
            try {
                const response = this.accessToken
                    ? await this.fetch(endpoint, { signal: stop.signal })
                    : await fetch(`${this.adminUrl}${endpoint}`, { signal: stop.signal });
                return response.ok ? ((await response.json()) as unknown) : undefined;
            } catch {
                return undefined;
            }
        })();
        return Promise.race([asking, late]).finally(() => {
            clearTimeout(timer);
        });
    }

    /**
     * Someone's profile card as data (bio, links, passport stamps), asked of Orbit with your sign-in so a friends-only
     * passport shows to their friends (#1585). Null when they have no profile; undefined when signed out, on no answer
     * in time, or on any error, so a copy already shown stays as it is.
     */
    /** Whether the player has signed in (what a guest may ask Orbit is less). */
    get signedIn(): boolean {
        return this.accessToken !== null;
    }

    /** Orbit's address (an origin), to tell its profile cards from any other page. */
    get adminOrigin(): string | null {
        return this.adminUrl;
    }

    async getProfileCard(uuid: string): Promise<unknown> {
        if (!this.adminUrl) return undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), DM_STATUS_TIMEOUT_MS);
        });
        const asking = (async () => {
            try {
                const response = await this.fetch(`/api/profile/${encodeURIComponent(uuid)}?embed=true`, {
                    headers: { Accept: "application/json" },
                });
                return (await response.json()) as unknown;
            } catch (error) {
                return (error as { status?: number }).status === 404 ? null : undefined;
            }
        })();
        return Promise.race([asking, late]).finally(() => {
            clearTimeout(timer);
        });
    }

    /**
     * The room a bot lives in, as the bot server tells someone who may message it (null for anyone else or a bot with
     * no room; undefined on no answer in time or any error). Read as a room card's link, so it only ever opens on this
     * game.
     */
    async getDmRoom(botId: string): Promise<unknown> {
        if (!this.botServerUrl) return null;
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<undefined>((resolve) => {
            timer = setTimeout(() => {
                stop.abort();
                resolve(undefined);
            }, DM_STATUS_TIMEOUT_MS);
        });
        const asking = (async () => {
            try {
                const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(botId)}/dm-room`, {
                    signal: stop.signal,
                });
                if (!response.ok) return null;
                const data = (await response.json()) as { room?: unknown };
                return data.room ?? null;
            } catch {
                // The bot server answers "no room" (or "not for you") with `room: null`: any error is no answer.
                return undefined;
            }
        })();
        return Promise.race([asking, late]).finally(() => {
            clearTimeout(timer);
        });
    }

    /**
     * The signed-in person's own Brick (game #1995): Orbit makes it the first time anyone asks for this account and
     * answers with the same one ever after, from every device. `deleted` when its owner deleted it on purpose: it is
     * not made again. Throws for a guest and when Orbit can't be reached.
     */
    async ensureMyBrick(): Promise<unknown> {
        const response = await this.fetch("/api/bricks/default", { method: "POST" });
        return response.json();
    }

    /**
     * A change to one of the person's Bricks, with a deadline: past it the request is dropped and this throws, so the
     * caller's usual failure shows instead of a switch or button that waits for good.
     */
    private async brickWrite(endpoint: string, options: RequestInit): Promise<unknown> {
        return await this.withDeadline("Orbit did not answer in time", BRICK_WRITE_TIMEOUT_MS, async (signal) => {
            // The answer's body is read inside the same deadline: headers that come in time with a body that never
            // ends would otherwise hold the switch as long as the connection lives
            const response = await this.fetch(endpoint, { ...options, signal });
            return (await response.json()) as unknown;
        });
    }

    /**
     * One request, the sign-in that comes first in it and the reading of its answer, all under one deadline: past it the request is
     * dropped and this throws with `timeoutMessage`. Raced as well as aborted, because the sign-in does not listen for the abort. What
     * `run` does after the deadline has been given up on is not reported again.
     */
    private async withDeadline<T>(
        timeoutMessage: string,
        ms: number,
        run: (signal: AbortSignal) => Promise<T>
    ): Promise<T> {
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                stop.abort();
                reject(new Error(timeoutMessage));
            }, ms);
        });
        try {
            const answer = run(stop.signal);
            answer.catch(() => undefined);
            return await Promise.race([answer, late]);
        } finally {
            clearTimeout(timer);
        }
    }

    /** Receipts and taps come from the signed-in visitor, never from a message body. */
    async visitorThanks(botId: string, change?: Record<string, unknown>): Promise<unknown> {
        return change
            ? this.brickWrite("/api/brick-thanks", { method: "POST", body: JSON.stringify(change) })
            : this.brickWrite(`/api/brick-thanks?botId=${encodeURIComponent(botId)}`, { cache: "no-store" });
    }

    /** The signed-in person's Bricks, for their Bricks page: the one everyone gets first, then the ones they made. */
    async listMyBricks(): Promise<unknown> {
        const response = await this.fetch("/api/bricks");
        return response.json();
    }

    /** The skills of one of the person's own Bricks, and what comes ready from Universe (Orbit answers only its owner). */
    async brickSkills(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/skills`, { method: "GET" });
    }

    /** One skill, or one being checked, with every file. */
    async brickSkill(brickId: string, skillId: string): Promise<unknown> {
        return await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/skills?skill=${encodeURIComponent(skillId)}`,
            { method: "GET" }
        );
    }

    async teachingInbox(botId: string, change: Record<string, unknown>): Promise<unknown> {
        return this.brickWrite(`/api/bricks/${encodeURIComponent(botId)}/teaching`, {
            method: "POST",
            body: JSON.stringify(change),
        });
    }

    async lessonThanks(id: string, action: "thank" | "undo"): Promise<unknown> {
        return this.brickWrite("/api/brick-thanks", { method: "POST", body: JSON.stringify({ id, action }) });
    }

    /**
     * Looks at a link or a file, or adds, switches, removes or saves a skill. A look answers `{ id }`; the rest answer with the
     * skills as they are now. Throws with Orbit's word for why as `code`.
     */
    async changeBrickSkills(brickId: string, change: Record<string, string | boolean>): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/skills`, {
            method: "POST",
            body: JSON.stringify(change),
        });
    }

    /** Only the two owner routes. The runner is a separate service, never called by a card. */
    async friendBricks(page: "connections" | "asks", action?: object): Promise<unknown> {
        const path = page === "asks" ? "/api/brick-friends/asks" : "/api/brick-friends";
        return this.brickWrite(path, action ? { method: "POST", body: JSON.stringify(action) } : { cache: "no-store" });
    }

    /** Who is in a shared Brick (`{ brick, you, people, teams, needsSuccessor }`), for someone in it or asked to join. */
    async getBrickPeople(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/people`, {});
    }

    /** Who someone who runs the Brick could add: friends and people in their universes (`{ people, universes }`). */
    async getBrickCandidates(brickId: string, query = ""): Promise<unknown> {
        const search = query ? `&q=${encodeURIComponent(query)}` : "";
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/people?add=1${search}`, {});
    }

    /** Adds people to a Brick, or everyone in a universe. Answers with who is in it now. */
    async addBrickPeople(
        brickId: string,
        add: { people: { uuid: string; part: "runs" | "uses" }[]; universeId?: string }
    ): Promise<unknown> {
        const answer = await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/people`, {
            method: "POST",
            body: JSON.stringify(add),
        });
        this.matchTeamChat(brickId);
        return answer;
    }

    async changeBrickPart(brickId: string, personUuid: string, part: "runs" | "uses"): Promise<unknown> {
        return await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/people/${encodeURIComponent(personUuid)}`,
            { method: "PATCH", body: JSON.stringify({ part }) }
        );
    }

    /** The AI key of the person's own that their chats with a shared Brick use; null goes back to as usual. */
    async setMyBrickKey(brickId: string, keyId: string | null): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/my-key`, {
            method: "POST",
            body: JSON.stringify({ keyId }),
        });
    }

    async removeBrickPerson(brickId: string, personUuid: string): Promise<unknown> {
        const answer = await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/people/${encodeURIComponent(personUuid)}`,
            { method: "DELETE" }
        );
        this.matchTeamChat(brickId);
        return answer;
    }

    async removeBrickUniverse(brickId: string, universeId: string): Promise<unknown> {
        const answer = await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/team/${encodeURIComponent(universeId)}`,
            { method: "DELETE" }
        );
        this.matchTeamChat(brickId);
        return answer;
    }

    /**
     * The team chat of a shared Brick (step 2): the bot server makes it the first time and puts the person in it, and
     * answers with its room (`{ roomId }`). Throws with a `code` when it can't.
     */
    async openTeamChat(brickId: string): Promise<unknown> {
        return await this.withDeadline(
            "The bot server did not answer in time",
            BRICK_WRITE_TIMEOUT_MS,
            async (signal) => {
                const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(brickId)}/team-chat`, {
                    method: "POST",
                    body: "{}",
                    signal,
                });
                return (await response.json()) as unknown;
            }
        );
    }

    /**
     * The people of a Brick changed: its team chat is matched to them now. Not waited for, and nothing is said when it
     * fails: the bot server matches every team chat again each minute.
     */
    private matchTeamChat(brickId: string): void {
        if (!this.botServerUrl) return;
        this.fetchBotServer(`/api/bots/${encodeURIComponent(brickId)}/team-chat/sync`, {
            method: "POST",
            body: "{}",
        }).catch((error) => console.warn("The team chat will be matched again shortly", error));
    }

    /**
     * Join or Not now, for a Brick the person is asked to join. `part` is the one the invitation showed, so a Join is
     * refused when it has changed since; `handOver` answers its holder asking them to take it over.
     */
    async answerBrickInvite(
        brickId: string,
        join: boolean,
        shown: { part: "runs" | "uses"; handOver: boolean }
    ): Promise<unknown> {
        const answer = await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/invite`, {
            method: "POST",
            body: JSON.stringify(shown.handOver ? { join, handOver: true } : { join, part: shown.part }),
        });
        this.matchTeamChat(brickId);
        return answer;
    }

    /**
     * Leaves a shared Brick. Its holder's leaving hands it on; `handTo` says to whom, and someone who only uses it is
     * asked first (`{ asked }`). `holder` is what the person was told they are, so a leave that would now mean something
     * else is refused.
     */
    async leaveBrick(brickId: string, leave: { holder: boolean; handTo?: string; ask?: boolean }): Promise<unknown> {
        const answer = await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/leave`, {
            method: "POST",
            body: JSON.stringify(leave),
        });
        this.matchTeamChat(brickId);
        return answer;
    }

    /** The holder stays after asking someone to take the Brick over. */
    async keepBrick(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/leave`, { method: "DELETE" });
    }

    /** What someone who runs a shared Brick can change about it (`{ brick }`). */
    async getSharedBrick(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}`, {});
    }

    async changeSharedBrick(
        brickId: string,
        change: { name?: string; description?: string; chatInstructions?: string; characterTextureId?: string }
    ): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}`, {
            method: "PATCH",
            body: JSON.stringify(change),
        });
    }

    /** Turns one of the person's own Bricks on or off. Answers with the Brick as it is now. */
    async setBrickEnabled(brickId: string, enabled: boolean): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}`, {
            method: "PATCH",
            body: JSON.stringify({ enabled }),
        });
    }

    /**
     * Saves a change to one of the person's own Bricks from its page (game #1996): its name, line, Personality or
     * switch. Answers with `{ brick }`, its card as it is now. Throws when Orbit refuses or can't be reached.
     */
    async changeMyBrick(brickId: string, change: BrickChange): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}`, {
            method: "PATCH",
            body: JSON.stringify(change),
        });
    }

    /**
     * Makes another Brick for the signed-in person (game #1996): New Brick on their Bricks page. Answers with
     * `{ brick }`. Throws when Orbit refuses or can't be reached: with `status` 429 and `code` "new_bricks_limit" (and `retryAt`,
     * when they can make another) when they have made too many new Bricks this hour. A `requestKey` makes a repeat of the same
     * request, after a dropped connection, give back the first Brick and not a second one.
     */
    async makeMyBrick(brick: { name: string; characterTextureId?: string; requestKey?: string }): Promise<unknown> {
        return await this.brickWrite("/api/bricks", { method: "POST", body: JSON.stringify(brick) });
    }

    /** The jobs the person's Bricks have open with each other (game #2277). Answers with `{ cards }`. */
    async getMyBrickWork(): Promise<unknown> {
        return await this.brickWrite("/api/bricks/work-cards", {});
    }

    /** One job, open or ended: `{ record }`. Throws with `status` 404 when there is none to show. */
    async getBrickWorkRecord(workId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/work-cards/${encodeURIComponent(workId)}`, {});
    }

    /** Stop on a job. Answers with `{ status }`, how the job stands now. */
    async stopBrickWork(workId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/work-cards/${encodeURIComponent(workId)}/stop`, { method: "POST" });
    }

    /**
     * A Brick's computer as its owner sees it (game #2000): whether it is on, what it is doing, how much of the month is
     * left. Only reads; it never makes or wakes anything. `{ computer }`.
     */
    async getBrickComputer(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/computer`, {});
    }

    /**
     * One folder of the files on a Brick's computer (`path` from its home folder, "" for home), for the person who holds the Brick. Orbit reads them from
     * the last saved copy: asking never turns the computer on. Hidden files are not in the answer, nor are the sign-ins and keys Orbit recognises.
     */
    async getBrickComputerFiles(brickId: string, path: string, cursor?: string | null): Promise<unknown> {
        const query = new URLSearchParams({ path });
        if (cursor) query.set("cursor", cursor);
        return await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/computer/files?${query.toString()}`,
            {}
        );
    }

    /** A ticket for one download of a file or a folder of a Brick computer's files: `{ state: "ready", ticket }`, or "preparing". */
    async getBrickComputerFileTicket(brickId: string, kind: "file" | "folder", path: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/computer/files/link`, {
            method: "POST",
            body: JSON.stringify({ kind, path }),
        });
    }

    /**
     * Where the browser posts a ticket to fetch the bytes itself (a form, so a big download streams to the person's disk and nothing of their
     * sign-in is in an address). Undefined before the game is connected to Orbit.
     */
    brickComputerDownloadUrl(brickId: string): string | undefined {
        return this.adminUrl
            ? `${this.adminUrl}/api/bricks/${encodeURIComponent(brickId)}/computer/files/download`
            : undefined;
    }

    /** One of the owner's calls on a Brick's computer (give, turn off, stop, take over, take over anyway, restart first, hand back, fill in details). */
    async brickComputerAction(
        brickId: string,
        action:
            | "give"
            | "turn-off"
            | "stop"
            | "take-over"
            | "take-over-anyway"
            | "restart"
            | "hand-back"
            | "fill-details",
        /** With "fill-details": what the screen showed Brick is ready to put in, and where. Orbit refuses the tap if Brick named something else since. */
        shown?: { what: string; where: string },
        /** With "stop": this tap's own id, so the same tap sent again (a renewed sign-in resends it) ends the jobs once. */
        commandId?: string,
        /**
         * With "stop": the jobs the screen showed when the person tapped (GPT's seventh note D2). Orbit ends only those still live, never a job that began since,
         * and answers which it stopped and which it left (`{ computer, stopped, left }`).
         */
        confirmedJobIds?: string[]
    ): Promise<unknown> {
        const base = `/api/bricks/${encodeURIComponent(brickId)}/computer`;
        // Every call has a deadline, so a stalled one fails and the controls and the poll carry on
        return action === "give"
            ? await this.brickWrite(base, { method: "POST" })
            : action === "turn-off"
            ? await this.brickWrite(base, { method: "DELETE" })
            : action === "fill-details" && shown
            ? await this.brickWrite(`${base}/${action}`, {
                  method: "POST",
                  body: JSON.stringify({ what: shown.what, where: shown.where }),
              })
            : action === "take-over-anyway"
            ? // The person chose to go on with a program still running (the check before a take over found one): the same take over, said so
              await this.brickWrite(`${base}/take-over`, { method: "POST", body: JSON.stringify({ anyway: true }) })
            : action === "stop" && confirmedJobIds && confirmedJobIds.length > 0
            ? await this.brickWrite(`${base}/${action}`, {
                  method: "POST",
                  body: JSON.stringify({ confirmedJobIds }),
                  ...commandHeader(commandId),
              })
            : await this.brickWrite(`${base}/${action}`, { method: "POST", ...commandHeader(commandId) });
    }

    /**
     * One of the owner's calls on one job of a Brick's computer: pause it, resume it, move it first in line, or cancel it alone (the other
     * jobs carry on). With "first", `pauseRunning` also pauses the job that has the computer and starts this one now; the paused one goes
     * on by itself afterwards. Orbit answers with the computer (`{ computer }`), or refuses with a 409 whose `reason` says why.
     */
    async brickComputerJobAction(
        brickId: string,
        jobId: string,
        action: "pause" | "resume" | "first" | "cancel",
        options: { pauseRunning?: boolean; commandId?: string; expected?: "not_started" } = {}
    ): Promise<unknown> {
        const url = `/api/bricks/${encodeURIComponent(brickId)}/computer/jobs/${encodeURIComponent(jobId)}/${action}`;
        // A Cancel that goes without a question (the job was shown as never started) says so: Orbit then cancels it only if it still has not
        // started, and otherwise cancels nothing and answers `{ ok: false, reason: "started" }`
        return action === "first" && options.pauseRunning
            ? await this.brickWrite(url, {
                  method: "POST",
                  body: JSON.stringify({ pauseRunning: true }),
                  ...commandHeader(options.commandId),
              })
            : action === "cancel" && options.expected === "not_started"
            ? await this.brickWrite(url, {
                  method: "POST",
                  body: JSON.stringify({ expected: "not_started" }),
                  ...commandHeader(options.commandId),
              })
            : await this.brickWrite(url, { method: "POST", ...commandHeader(options.commandId) });
    }

    /** Something new for one job, in the person's own words ("use 12 March instead"): it reaches the job within seconds. `{ computer }`. */
    async noteToBrickComputerJob(brickId: string, jobId: string, text: string, commandId?: string): Promise<unknown> {
        return await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/computer/jobs/${encodeURIComponent(jobId)}/note`,
            { method: "POST", body: JSON.stringify({ text }), ...commandHeader(commandId) }
        );
    }

    /** What one job has done so far, oldest first (`{ steps }`). Only reads; it never wakes the computer. */
    async getBrickComputerJobActivity(brickId: string, jobId: string): Promise<unknown> {
        return await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/computer/jobs/${encodeURIComponent(jobId)}/activity`,
            {}
        );
    }

    /** Dismisses the notice of how a job ended ("stopped waiting for you", "this month's time ran out"): only the ending it was shown for. */
    async dismissBrickComputerNotice(brickId: string, jobId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/computer/dismiss`, {
            method: "POST",
            body: JSON.stringify({ jobId }),
        });
    }

    /**
     * A ticket for the screen of the person's own computer, to open on the bot server within a minute. Watch by default; input is only
     * for the person who has taken over. Never wakes a machine: a resting computer, or input before a take over, answers 409, which is
     * `undefined` (nothing to show now). A request that did not go through is "failed", so the screen can ask again soon.
     */
    async screenTicketForBrick(
        brickId: string,
        mode: "watch" | "input"
    ): Promise<{ ticket: string } | undefined | "failed"> {
        try {
            const data = (await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/computer/screen`, {
                method: "POST",
                body: JSON.stringify({ mode }),
            })) as { ticket?: unknown; resting?: unknown; notTakenOver?: unknown };
            if (typeof data.ticket === "string") return { ticket: data.ticket };
            return data.resting === true || data.notTakenOver === true ? undefined : "failed";
        } catch (error) {
            return (error as { status?: number }).status === 409 ? undefined : "failed";
        }
    }

    /** Where the screen socket is on the bot server for a ticket (wss on a secure page), or null when the bot server's address was refused. */
    screenSocketUrl(ticket: string): string | null {
        const base = this.getBotServerUrl();
        if (!base) return null;
        return `${base.replace(/^http/, "ws").replace(/\/+$/, "")}/computer/screen?ticket=${encodeURIComponent(
            ticket
        )}`;
    }

    /**
     * The signed-in person's Usage page (game #1999): one bar and plain words for Universe AI, computer time and storage
     * for someone whose Brick uses a computer, and one line while they have extra usage. Throws when Orbit can't be reached.
     */
    async getMyUsage(): Promise<unknown> {
        const response = await this.fetch("/api/me/usage");
        return response.json();
    }

    /**
     * "Ask for more" on the Usage page, when Instant Apps credit or computer time is used up (the category says which;
     * Orbit reads none as the computer's). Only a request to the Universe team: no debt. Throws when Orbit refuses or
     * can't be reached.
     */
    async askForMoreUsage(category?: "apps" | "computer"): Promise<unknown> {
        const response = await this.fetch("/api/me/usage/ask-for-more", {
            method: "POST",
            ...(category
                ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category }) }
                : {}),
        });
        return response.json();
    }

    /**
     * One call about Apps (game #2001), with a deadline like a Brick's. Orbit answers some writes with nothing (204): that
     * is `undefined`, not an error. Throws when Orbit refuses or can't be reached.
     */
    private async appsCall(endpoint: string, options: RequestInit = {}): Promise<unknown> {
        return await this.withDeadline("Orbit did not answer in time", BRICK_WRITE_TIMEOUT_MS, async (signal) => {
            const response = await this.fetch(endpoint, { ...options, signal });
            const body = await response.text();
            return body ? (JSON.parse(body) as unknown) : undefined;
        });
    }

    /** The apps the person connected, with the Bricks of theirs that use each, and the Bricks they have. */
    async getMyApps(): Promise<unknown> {
        return await this.appsCall("/api/me/apps");
    }

    /** What the safe form for a key shows (game #2044): the service, where the key will be sent, and what is checked. Only for the person it was opened for. */
    async getKeyForm(formId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/key-forms/${encodeURIComponent(formId)}`);
    }

    /** Opens the safe form for a service Universe ships, or for replacing the key of an app of theirs. Answers the form's id. */
    async openKeyForm(target: { service: string } | { connectionId: string }): Promise<string> {
        const answer = (await this.appsCall("/api/me/apps/key-forms", {
            method: "POST",
            body: JSON.stringify(target),
        })) as { id?: unknown } | undefined;
        if (typeof answer?.id !== "string" || !answer.id) throw new Error("The form was not opened");
        return answer.id;
    }

    /**
     * The key, typed into the safe form. It goes straight to Orbit and nowhere else, and is never read back: the answer holds the
     * app's id and name. A refusal is thrown with Orbit's `status` and `code` (rejected, mode_change, invalid_key, unreachable,
     * expired, used, too_many).
     */
    async submitKey(formId: string, key: string, confirmChange = false): Promise<{ id: string; name: string }> {
        const answer = (await this.appsCall(`/api/me/apps/key-forms/${encodeURIComponent(formId)}/key`, {
            method: "POST",
            body: JSON.stringify({ key, ...(confirmChange ? { confirmChange: true } : {}) }),
        })) as { id?: unknown; name?: unknown } | undefined;
        if (typeof answer?.id !== "string" || !answer.id) throw new Error("The key was not saved");
        return { id: answer.id, name: typeof answer.name === "string" ? answer.name : "" };
    }

    /** "Add your own app": connects an app by its link. No Brick uses it until the person lets one. Answers `{ id, name }`
     * (201 for a new app, 200 with the first app for a repeated `requestKey`; 409 when the key comes back with a different app). */
    async addMyApp(app: {
        name: string;
        serverUrl: string;
        authType: "none" | "bearer" | "api-key" | "oauth";
        authConfig?: string;
        headers?: Record<string, string>;
        /** The same key again answers with the app the first try made (200), so a repeat after a timeout makes no second app */
        requestKey?: string;
    }): Promise<unknown> {
        return await this.appsCall("/api/me/apps", { method: "POST", body: JSON.stringify(app) });
    }

    /** What an app of the person's can do, listed from the app itself once it is connected: `{ things: string[] }`. */
    async getMyAppThings(appId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/${encodeURIComponent(appId)}/things`);
    }

    /**
     * "Use my own GitHub key instead" (game #2041): the key goes to Orbit, which checks it with GitHub and keeps it locked; it is
     * never shown again. Answers `{ id, login }`. Throws with `code` "refused" when GitHub did not take the key.
     */
    async saveGitHubKey(key: string): Promise<unknown> {
        return await this.appsCall("/api/me/apps/github/key", { method: "POST", body: JSON.stringify({ key }) });
    }

    /**
     * Finishes a GitHub sign-in that came back to the sign-in window, as the signed-in person (only the person who started it can).
     * `installUrl` when Universe's GitHub App is not added anywhere of theirs yet: the page to pick where it works.
     */
    async finishGitHubSignIn(state: string, code: string): Promise<{ installUrl: string | null }> {
        const answer = (await this.appsCall("/api/me/apps/github/finish", {
            method: "POST",
            body: JSON.stringify({ state, code }),
        })) as { installUrl?: unknown } | undefined;
        return {
            installUrl:
                typeof answer?.installUrl === "string" && answer.installUrl.startsWith("https://github.com/")
                    ? answer.installUrl
                    : null,
        };
    }

    /** "Switch back to GitHub sign-in": the pasted key is deleted from Universe; the person signs in on GitHub again. */
    async dropGitHubKey(): Promise<unknown> {
        return await this.appsCall("/api/me/apps/github/key", { method: "DELETE" });
    }

    /**
     * Where one repository stands for the person's GitHub (the permission card, mock approved 7 Dec 2026): `state` (in, key,
     * waiting, not_let_in, read_only, unknown) and the GitHub pages the card opens. Throws (404) without a GitHub connection.
     */
    async getGitHubAccess(repo: string): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/github/access?repo=${encodeURIComponent(repo)}`);
    }

    /**
     * "Use a key for just this repository": the key goes to Orbit, which checks it with GitHub and keeps it locked; no Brick or
     * page ever reads it back. Answers `{ repo, login }`. Throws with `code` refused, not_this_repo, read_only or unavailable.
     */
    async saveGitHubRepoKey(repo: string, key: string): Promise<unknown> {
        return await this.appsCall("/api/me/apps/github/repo-key", {
            method: "POST",
            body: JSON.stringify({ repo, key }),
        });
    }

    /** Removes the key saved for one repository: the person's own GitHub sign-in is used there again. */
    /** With `keyId` (from the card's look) only that key is removed; Orbit answers 409 `key_changed` when a newer one was saved since. */
    async dropGitHubRepoKey(repo: string, keyId?: string): Promise<unknown> {
        return await this.appsCall("/api/me/apps/github/repo-key", {
            method: "DELETE",
            body: JSON.stringify(keyId ? { repo, keyId } : { repo }),
        });
    }

    /** One of the person's apps: its Bricks, where it is lent, and the universes it could still be lent to. */
    async getMyApp(appId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/${encodeURIComponent(appId)}`);
    }

    /**
     * "Connect" on an app of the list a super admin keeps (by its key): makes the person's connection to it, or answers
     * the one they already have. Nothing signs in yet and no Brick uses it yet. Answers its id.
     */
    async connectListedApp(key: string): Promise<string> {
        const answer = (await this.appsCall("/api/me/apps", {
            method: "POST",
            body: JSON.stringify({ catalogKey: key }),
        })) as { id?: unknown } | undefined;
        if (typeof answer?.id !== "string" || !answer.id) throw new Error("The app was not connected");
        return answer.id;
    }

    /** "Let it use Tavily": one of the person's own Bricks may use one of their own apps. */
    async letBrickUseApp(appId: string, botId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/${encodeURIComponent(appId)}/bricks`, {
            method: "POST",
            body: JSON.stringify({ botId }),
        });
    }

    /** "Remove": the Brick stops using the app at once, also in a chat that is already open. */
    async removeBrickFromApp(appId: string, botId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/${encodeURIComponent(appId)}/bricks/${encodeURIComponent(botId)}`, {
            method: "DELETE",
        });
    }

    /**
     * "Other people" on an app's page for one Brick of the person's (game #2006): whether others can ask it for jobs from this app,
     * which jobs, and the two limits. Never the app's link, key or account.
     */
    async getAppShare(appId: string, botId: string): Promise<unknown> {
        return await this.appsCall(this.shareUrl(appId, botId));
    }

    /** "Let others use it": starts with the jobs picked (none picked is the one job there is). Answers what is shared. */
    async startAppShare(
        appId: string,
        botId: string,
        start: { jobs?: unknown[]; usesPerDayEveryone?: number; usesPerDayPerson?: number } = {}
    ): Promise<unknown> {
        return await this.appsCall(this.shareUrl(appId, botId), { method: "POST", body: JSON.stringify(start) });
    }

    /** "Change": the whole list of jobs people can ask for (one left out stops at once) and the two limits. */
    async changeAppShare(
        appId: string,
        botId: string,
        change: { jobs?: unknown[]; usesPerDayEveryone?: number; usesPerDayPerson?: number }
    ): Promise<unknown> {
        return await this.appsCall(this.shareUrl(appId, botId), { method: "PATCH", body: JSON.stringify(change) });
    }

    /** "Stop letting others use it": every later ask is refused at once, in a chat that is already open too. */
    async stopAppShare(appId: string, botId: string): Promise<unknown> {
        return await this.appsCall(this.shareUrl(appId, botId), { method: "DELETE" });
    }

    private shareUrl(appId: string, botId: string): string {
        return `/api/me/apps/${encodeURIComponent(appId)}/bricks/${encodeURIComponent(botId)}/share`;
    }

    /** Disconnects one of the person's apps: every Brick and bot stops using it at once. */
    async disconnectMyApp(appId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/${encodeURIComponent(appId)}`, { method: "DELETE" });
    }

    /** "Lend": lends one of the person's apps to a universe where they manage bots. Asked again, it changes the limits. */
    async lendApp(
        appId: string,
        lend: { universeId: string; things: string[] | null; usesPerDay: number | null }
    ): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/${encodeURIComponent(appId)}/lends`, {
            method: "POST",
            body: JSON.stringify(lend),
        });
    }

    /** "Change": the limits of a lend. */
    async changeAppLend(
        appId: string,
        universeId: string,
        change: { things: string[] | null; usesPerDay: number | null }
    ): Promise<unknown> {
        return await this.appsCall(
            `/api/me/apps/${encodeURIComponent(appId)}/lends/${encodeURIComponent(universeId)}`,
            { method: "PATCH", body: JSON.stringify(change) }
        );
    }

    /** "Take back": every bot there stops at once, also in open chats. */
    async takeAppBack(appId: string, universeId: string): Promise<unknown> {
        return await this.appsCall(
            `/api/me/apps/${encodeURIComponent(appId)}/lends/${encodeURIComponent(universeId)}`,
            { method: "DELETE" }
        );
    }

    /** "Your universes": the universes where the person manages bots, each with how many apps belong to it. */
    async getMyAppUniverses(): Promise<unknown> {
        return await this.appsCall("/api/me/universes");
    }

    /** The apps that belong to one universe, which the person manages. */
    async getUniverseApps(universeId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/universes/${encodeURIComponent(universeId)}/apps`);
    }

    /** One app that belongs to a universe: who connected it, its managers, its bots, and who could be added as a manager. */
    async getTeamApp(appId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/team-apps/${encodeURIComponent(appId)}`);
    }

    /** "Add a manager": a person who can manage bots in that universe. */
    async addTeamAppManager(appId: string, userId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/team-apps/${encodeURIComponent(appId)}/managers`, {
            method: "POST",
            body: JSON.stringify({ userId }),
        });
    }

    /** Takes a manager off a universe's app. */
    async removeTeamAppManager(appId: string, personId: string): Promise<unknown> {
        return await this.appsCall(
            `/api/me/team-apps/${encodeURIComponent(appId)}/managers/${encodeURIComponent(personId)}`,
            { method: "DELETE" }
        );
    }

    /** Disconnects a universe's app: every bot stops using it at once. */
    async disconnectTeamApp(appId: string): Promise<unknown> {
        return await this.appsCall(`/api/me/team-apps/${encodeURIComponent(appId)}`, { method: "DELETE" });
    }

    /** The address of the app's own sign-in page, for Reconnect. The return fills the app once, for everyone who uses it. */
    async startAppSignIn(appId: string, redirectUrl: string, callbackUrl: string): Promise<string> {
        const answer = (await this.appsCall(
            `/api/me/apps/${encodeURIComponent(appId)}/sign-in?redirectUrl=${encodeURIComponent(
                redirectUrl
            )}&callbackUrl=${encodeURIComponent(callbackUrl)}`
        )) as { authorizeUrl?: unknown } | undefined;
        if (typeof answer?.authorizeUrl !== "string" || !answer.authorizeUrl) {
            throw new Error("The app's sign-in did not start");
        }
        return answer.authorizeUrl;
    }

    /** "Connect another": the apps a super admin put on the list, which sign in on their own official page. */
    async getAppCatalog(): Promise<unknown> {
        return await this.appsCall("/api/me/apps/catalog");
    }

    /** The ready-made apps. Orbit answers 404 while there are none to offer, exactly like a route that is not there: that is an empty list. */
    async getReadyMadeApps(): Promise<unknown> {
        try {
            return await this.appsCall("/api/me/apps/ready-made");
        } catch (error) {
            if ((error as { status?: number }).status === 404) return { apps: [] };
            throw error;
        }
    }

    /** The Instant Apps, ready to use with nothing to connect. Orbit answers 404 while there are none: that is an empty list. */
    async getInstantApps(): Promise<unknown> {
        try {
            return await this.appsCall("/api/me/apps/instant");
        } catch (error) {
            if ((error as { status?: number }).status === 404) return { apps: [] };
            throw error;
        }
    }

    /** "Connect" on a ready-made app: the person's connection and the address of the app's own sign-in page, unless already signed in. */
    async connectReadyMadeApp(key: string, returnUrl: string): Promise<unknown> {
        return await this.appsCall("/api/me/apps/ready-made", {
            method: "POST",
            body: JSON.stringify({ key, returnUrl }),
        });
    }

    /**
     * One page of every App there is (the Apps directory): `q` and `group` narrow it on Orbit, `cursor` is where the next page starts.
     * Orbit answers 404 while Apps are off: that is an empty page, like the lists before it.
     */
    async getAppDirectory(query: {
        q?: string;
        group?: string;
        cursor?: string | null;
        limit?: number;
    }): Promise<unknown> {
        const params = new URLSearchParams();
        if (query.q) params.set("q", query.q);
        if (query.group) params.set("group", query.group);
        if (query.cursor) params.set("cursor", query.cursor);
        if (query.limit) params.set("limit", String(query.limit));
        const suffix = params.toString();
        try {
            return await this.appsCall(`/api/me/apps/directory${suffix ? `?${suffix}` : ""}`);
        } catch (error) {
            if ((error as { status?: number }).status === 404) return { total: 0, apps: [], nextCursor: null };
            throw error;
        }
    }

    /** The groups of Apps with their counts, and the popular ones. 404 (Apps off) is an empty answer. */
    async getAppDirectoryGroups(): Promise<unknown> {
        try {
            return await this.appsCall("/api/me/apps/directory/groups");
        } catch (error) {
            if ((error as { status?: number }).status === 404) return { total: 0, groups: [], popular: [] };
            throw error;
        }
    }

    /** One App's page: its description, what it can do under four headings, and the fields a key App asks for. */
    async getAppDirectoryApp(key: string, options: { allActions?: boolean } = {}): Promise<unknown> {
        const suffix = options.allActions ? "?actions=all" : "";
        return await this.appsCall(`/api/me/apps/directory/${encodeURIComponent(key)}${suffix}`);
    }

    /** "Ask for it" on an App that needs a one-time setup. Asking again is the same ask. */
    async askForApp(key: string): Promise<unknown> {
        return await this.appsCall(`/api/me/apps/directory/${encodeURIComponent(key)}/ask`, { method: "POST" });
    }

    /**
     * "Ask for “acme crm”": the name of an App that is not in the list, so it is counted. Only the name is sent. Orbit counts how
     * many people asked, never who wrote what.
     */
    async askForAppName(name: string): Promise<unknown> {
        return await this.appsCall("/api/me/apps/asks", { method: "POST", body: JSON.stringify({ name }) });
    }

    /** The Apps the person asked for, and when each became ready. 404 (Apps off) is an empty list. */
    async getAppAsks(): Promise<unknown> {
        try {
            return await this.appsCall("/api/me/apps/asks");
        } catch (error) {
            if ((error as { status?: number }).status === 404) return { asks: [] };
            throw error;
        }
    }

    /**
     * "Connect" on an App that takes the person's own key: the fields go straight to Orbit, which passes them on and keeps none.
     * Answers the connection's id. Throws with Orbit's `status`: 400 (a field is missing), 422 (the App did not accept it), 503.
     */
    async connectAppWithKey(key: string, fields: Record<string, string>): Promise<string> {
        const answer = (await this.appsCall("/api/me/apps/ready-made", {
            method: "POST",
            body: JSON.stringify({ key, fields }),
        })) as { id?: unknown } | undefined;
        if (typeof answer?.id !== "string" || !answer.id) throw new Error("The App was not connected");
        return answer.id;
    }

    /** An App's logo as an address the page can show: Orbit's own picture route, never anyone else's. Null for anything else. */
    appLogoUrl(path: string): string | null {
        if (!this.adminUrl || !/^\/api\/me\/apps\/logo\/[^\s?#]+$/.test(path)) return null;
        return `${this.adminUrl}${path}`;
    }

    /** "More apps it can use here" on a room bot's page: apps lent to its universe by the asker, and the universe's own. */
    async getAppsABotCouldUse(botId: string): Promise<unknown> {
        return await this.appsCall(`/api/bots/${encodeURIComponent(botId)}/apps/available`);
    }

    /** "Let Guide use it". */
    async letBotUseApp(botId: string, connectionId: string): Promise<unknown> {
        return await this.appsCall(`/api/bots/${encodeURIComponent(botId)}/apps/available`, {
            method: "POST",
            body: JSON.stringify({ connectionId }),
        });
    }

    /** Deletes one of the person's own Bricks: it stops at once and waits under Deleted, with Undo. */
    async deleteMyBrick(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}`, { method: "DELETE" });
    }

    /**
     * What a bot remembers about the signed-in person (game #2003), one thing at a time. Only their own list: Orbit
     * never answers this for anyone else, whoever owns or manages the bot.
     */
    async getMyMemory(botId: string): Promise<unknown> {
        // With the deadline brickWrite gives: a read that never answers shows Retry instead of loading for good
        return await this.brickWrite(`/api/bots/${encodeURIComponent(botId)}/my-memory`, {});
    }

    /** The person makes a bot forget one thing from their list, or everything it remembers about them. */
    async forgetMyMemory(botId: string, what: { itemId: string } | { everything: true }): Promise<unknown> {
        return await this.brickWrite(`/api/bots/${encodeURIComponent(botId)}/my-memory/forget`, {
            method: "POST",
            body: JSON.stringify(what),
        });
    }

    /** A Brick's goals and tasks for its owner (game #2002): `{ items }`, each with the part of the page it sits in. */
    async getBrickItems(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/items`, {});
    }

    /** Everything the person gave any of their Bricks (game #2002): `{ items }`, each with its `brickId` and `brickName`. */
    async getAllBrickItems(): Promise<unknown> {
        return await this.brickWrite("/api/bricks/items", {});
    }

    /** Everything one Brick did by itself for its owner, newest first (game #2002): `{ runs, next }`; `before` is the last page's `next`. */
    async getBrickDid(brickId: string, before?: string): Promise<unknown> {
        const query = before ? `?before=${encodeURIComponent(before)}` : "";
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/did${query}`, {});
    }

    /**
     * The owner's own tap on a goal or task (game #2002): Pause, Resume, Mark done, Reopen, Snooze, Keep going or Run now. Answers `{ item }`
     * (and `{ run }` for Run now). `key` is Run now's own idempotency key: the same tap sent twice is one run.
     */
    async tapBrickItem(brickId: string, itemId: string, action: string, key?: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/items/${encodeURIComponent(itemId)}`, {
            method: "PATCH",
            body: JSON.stringify(key === undefined ? { action } : { action, key }),
        });
    }

    /**
     * A Brick's files for its owner (game #2003): the first look at what it made, what they sent it, and what is on its
     * computer, with every file counted.
     */
    async getBrickFiles(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/files`, {});
    }

    /**
     * One page of a Brick's files, newest first: the files it made or the files they sent, from the `cursor` a page
     * before gave (none: the newest), keeping only those with the words of `search` in their name. The list goes on by
     * cursor however many files there are, and a file deleted meanwhile moves nothing else.
     */
    async getBrickFilesPage(
        brickId: string,
        page: { section: "made" | "sent"; cursor?: string | null; search?: string }
    ): Promise<unknown> {
        const query = new URLSearchParams({ section: page.section });
        if (page.cursor) query.set("cursor", page.cursor);
        if (page.search) query.set("q", page.search);
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/files?${query.toString()}`, {});
    }

    /** The person's Drive: room used and what is newest; with words, the files and Pages named like them. */
    async getDrive(words?: string): Promise<unknown> {
        const query = words === undefined ? "" : `?${new URLSearchParams({ q: words }).toString()}`;
        return await this.brickWrite(`/api/bricks/drive${query}`, {});
    }

    /** A first page, when this Orbit has a converter. Full files from chat readers never take this route. */
    async filePreview(body: FormData, signal: AbortSignal): Promise<Response> {
        return this.fetch("/api/bricks/drive/preview", { method: "POST", body, signal, redirect: "error" });
    }

    /** What "Free up space" can clear. */
    async getDriveClearable(): Promise<unknown> {
        return await this.brickWrite("/api/bricks/drive/clear", {});
    }

    /** Clears what is ticked, for good. Leftovers go the next time each computer is on; none is turned on for it. */
    async clearDrive(what: { trash: boolean; leftovers: boolean; copies: boolean }): Promise<unknown> {
        return await this.brickWrite("/api/bricks/drive/clear", { method: "POST", body: JSON.stringify(what) });
    }

    /** The files deleted in the last 30 days. */
    async getDeletedFiles(): Promise<unknown> {
        return await this.brickWrite("/api/bricks/drive/trash", {});
    }

    /** Puts a deleted file back with its Brick, or removes it for good. */
    async changeDeletedFile(action: "restore" | "remove", id: string): Promise<unknown> {
        return await this.brickWrite("/api/bricks/drive/trash", {
            method: "POST",
            body: JSON.stringify({ action, id }),
        });
    }

    /** "Get more": asks for more Drive space. Asking charges nothing and gives nothing. */
    async askMoreDriveSpace(): Promise<unknown> {
        return await this.brickWrite("/api/bricks/drive/more", { method: "POST" });
    }

    /** Deletes a file the owner sent their Brick: the one change the files list allows. */
    async deleteBrickFile(brickId: string, fileId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/files/${encodeURIComponent(fileId)}`, {
            method: "DELETE",
        });
    }

    /**
     * One file a Brick's computer made for its owner, as bytes. Opened with the owner's own sign-in (the file is theirs alone), so it is read here and
     * saved from the page rather than followed as a link. Throws when Orbit refuses or has no such file.
     */
    async getBrickResult(brickId: string, fileId: string, signal?: AbortSignal): Promise<Blob> {
        const response = await this.fetch(
            `/api/bricks/${encodeURIComponent(brickId)}/files/results/${encodeURIComponent(fileId)}`,
            { signal }
        );
        return await response.blob();
    }

    /** Deletes a file a Brick's computer made for its owner: the kept copy goes. */
    async deleteBrickResult(brickId: string, fileId: string): Promise<unknown> {
        return await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/files/results/${encodeURIComponent(fileId)}`,
            { method: "DELETE" }
        );
    }

    /** What a person's Bricks' computers made, whose Brick is gone: theirs, with "A deleted Brick" on them. */
    async getDeletedBrickResults(cursor?: string | null): Promise<unknown> {
        return await this.brickWrite(
            cursor ? `/api/bricks/results?cursor=${encodeURIComponent(cursor)}` : "/api/bricks/results",
            {}
        );
    }

    /** One of the person's own results, whichever Brick made it (it may be gone), as bytes. Throws when Orbit refuses or has no such file. */
    async getOwnBrickResult(fileId: string): Promise<Blob> {
        const response = await this.fetch(`/api/bricks/results/${encodeURIComponent(fileId)}`);
        return await response.blob();
    }

    /** Deletes one of the person's own results: the kept copy goes. */
    async deleteOwnBrickResult(fileId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/results/${encodeURIComponent(fileId)}`, { method: "DELETE" });
    }

    /** Brings a deleted Brick back while it still waits. Answers with the Brick as it is now. */
    async undoMyBrick(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/undo`, { method: "POST" });
    }

    /* ---- Brick templates (game #2008). Every call has a Brick's deadline, so no button waits for good. ---- */

    /** "Start from a template": the person's starred ones, a few picks, and Bricks they met that share one. */
    async getTemplateLists(): Promise<unknown> {
        return await this.brickWrite("/api/brick-templates", {});
    }

    /** The look before creating a Brick from a template (`{ template }`). Rejects with status 404 when it is not there. */
    async getTemplatePreview(templateId: string, fromDiscover = false): Promise<unknown> {
        // From Discover, Orbit credits the maker by their public name only
        const from = fromDiscover ? "?from=discover" : "";
        return await this.brickWrite(`/api/brick-templates/${encodeURIComponent(templateId)}${from}`, {});
    }

    /** "Create Brick": the person's own new Brick from a template. Answers with its card and where it came from. */
    async useTemplate(templateId: string, name?: string, fromDiscover = false, version?: number): Promise<unknown> {
        const query = new URLSearchParams();
        if (fromDiscover) query.set("from", "discover");
        // The version they read: Orbit refuses ("changed") when the maker has shared a newer one since
        if (version !== undefined) query.set("version", String(version));
        const asked = query.toString() ? `?${query.toString()}` : "";
        return await this.brickWrite(`/api/brick-templates/${encodeURIComponent(templateId)}/use${asked}`, {
            method: "POST",
            body: JSON.stringify(name ? { name } : {}),
        });
    }

    /** Star keeps a template for later; starring twice is the same star. */
    async starTemplate(templateId: string, starred: boolean): Promise<unknown> {
        return await this.brickWrite(`/api/brick-templates/${encodeURIComponent(templateId)}/star`, {
            method: starred ? "PUT" : "DELETE",
        });
    }

    /** The template on the card of a Brick someone meets (`{ template }`, null when it shares none). */
    async getTemplateOfBrick(botId: string): Promise<unknown> {
        return await this.brickWrite(`/api/brick-templates/for-brick/${encodeURIComponent(botId)}`, {});
    }

    /** A Brick's own "Template" group, for its owner. */
    async getMakerTemplate(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/template`, {});
    }

    /** The look before sharing: exactly what would go with the template. Writes nothing. */
    async lookAtTemplate(brickId: string, choices: Record<string, unknown>): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/template/look`, {
            method: "POST",
            body: JSON.stringify(choices),
        });
    }

    /** "Share as a template" / "Share your latest changes": shares exactly the look the `token` names. */
    async shareTemplate(brickId: string, request: Record<string, unknown>): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/template`, {
            method: "PUT",
            body: JSON.stringify(request),
        });
    }

    /** "Stop sharing": nobody new can use it; no Brick is touched. */
    async stopSharingTemplate(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/template`, { method: "DELETE" });
    }

    /** A Brick made from a template: where it came from, what it still needs, and a "Template updated" to review. */
    async getMadeFrom(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/made-from`, {});
    }

    /** "Template updated": the owner takes some parts, all or none of what the maker changed. */
    async takeTemplateUpdate(brickId: string, version: number, take: string[]): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/made-from/update`, {
            method: "POST",
            body: JSON.stringify({ version, take }),
        });
    }

    /**
     * Tells the bot server that a Brick was deleted or brought back, so it reads the Brick again now instead of within
     * the minute. Never throws: without it the change still arrives, a little later.
     */
    async tellBrickChanged(brickId: string): Promise<void> {
        if (!this.botServerUrl) return;
        try {
            await this.fetchBotServer(`/api/bots/${encodeURIComponent(brickId)}/brick-changed`, { method: "POST" });
        } catch (error) {
            console.warn("Could not tell the bot server about a Brick", error);
        }
    }

    /**
     * What a Brick's page says about visiting, for the room the person is in (game #2005): `{ state, place }`. Orbit
     * answers only its owner. Throws when it refuses or can't be reached.
     */
    async getBrickVisit(brickId: string, roomUrl: string): Promise<unknown> {
        // With the deadline brickWrite gives, like the Brick controls beside it: a read or a button that never hears back fails
        // instead of leaving the visit controls hidden or disabled until the page is reloaded
        return await this.brickWrite(
            `/api/bricks/${encodeURIComponent(brickId)}/visit?roomUrl=${encodeURIComponent(roomUrl)}`,
            {}
        );
    }

    /**
     * "Bring along" (game #2005): the Brick walks beside its owner from the room they are in. Whichever Brick walked
     * with them before goes home. Throws with `status` 409 when the place does not take visiting Bricks or the Brick is
     * switched off.
     */
    async startBrickVisit(brickId: string, roomUrl: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/visit`, {
            method: "POST",
            body: JSON.stringify({ roomUrl }),
        });
    }

    /** "End visit" (game #2005): the Brick goes home. Only the visit goes; nothing of the Brick changes. */
    async endBrickVisit(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/visit`, { method: "DELETE" });
    }

    /**
     * The Bricks that live in this room and the person's own Bricks that can be added to it (game #2005), for the map
     * editor's list: `{ here: [...], mine: [...] }`. Orbit answers only someone who can manage bots here. Throws when it
     * refuses or can't be reached.
     */
    async getRoomBricks(roomUrl: string): Promise<unknown> {
        // With the deadline brickWrite gives, like the Brick controls beside it: a list or a button that never hears back fails
        return await this.brickWrite(`/api/brick-homes?roomUrl=${encodeURIComponent(roomUrl)}`, {});
    }

    /**
     * "Add here" (game #2005): the person's Brick gets a home in this room, standing at the spot they picked. Placing it
     * again moves it. Answers `{ home, keyNote }`. Throws with `status` 403 when they cannot manage bots here.
     */
    async placeBrickHome(
        brickId: string,
        roomUrl: string,
        spot: { behaviorType?: string; behaviorConfig?: unknown }
    ): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/home`, {
            method: "PUT",
            body: JSON.stringify({ roomUrl, ...spot }),
        });
    }

    /** Where a Brick lives, for its page (game #2005): `{ home }`, with `home` null when it has none. */
    async getBrickHome(brickId: string): Promise<unknown> {
        return await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/home`, {});
    }

    /** "Take out" / "Take it out of this room" (game #2005): the Brick goes back to its owner's Bricks, nothing is deleted. */
    async takeBrickOut(brickId: string): Promise<void> {
        await this.brickWrite(`/api/bricks/${encodeURIComponent(brickId)}/home`, { method: "DELETE" });
    }

    /**
     * Tells the bot server the person walked into a room, brought a Brick along or ended the visit, so the Brick they
     * walk with is put beside them on this room's map or taken off it (game #2005). `position` is only where it first
     * appears. Never throws: without it the Brick is put on the map the next time the person walks into a room. Answers
     * whether the Brick is on the map now; undefined when the bot server could not be asked. `ending` is the sync after an
     * ended visit: it only takes the Brick off, wherever the person stands.
     */
    async syncVisitingBrick(
        position?: { x: number; y: number },
        options?: { ending?: boolean; recheck?: boolean; entry?: boolean }
    ): Promise<boolean | undefined> {
        const roomId = this.roomId;
        if (!this.botServerUrl || !roomId) return undefined;
        // The sync after an ended visit takes the looking after of the visit that ends off as it STARTS: whatever it hears, or does not
        // hear (it may run out of time), says nothing about a visit that is started after it
        if (options?.ending) this.stopVisitRecheck();
        const generation = this.visitRecheckGeneration;
        // Of the syncs that may change the looking after (walking in, bringing along; not its own checks nor the end of a visit),
        // only the latest one sent decides: an older one that is answered later says nothing about a visit started since
        // A check of its own does not count as one of them, but it carries the count it was sent under: answered after a newer sync, it is
        // passed by it, so a "not here" from before a Bring along never stops the looking after that sync started
        const serial = options?.ending ? undefined : options?.recheck ? this.visitSyncSerial : ++this.visitSyncSerial;
        try {
            // With a deadline over the request and the body, like Orbit's visit calls: the Brick page's buttons wait for this,
            // so a bot server that never answers must not leave them disabled
            const answer = await this.withDeadline<{ present?: unknown; reason?: unknown } | null>(
                "The Brick server did not answer in time",
                BRICK_WRITE_TIMEOUT_MS,
                async (signal) => {
                    const response = await this.fetchBotServer("/api/bricks/visit/sync", {
                        method: "POST",
                        signal,
                        body: JSON.stringify({
                            roomId,
                            ...(position ?? {}),
                            ...(options?.ending
                                ? { ending: true }
                                : this.enteredRoomAt !== null
                                ? { enteredAt: this.enteredRoomAt, clientId: this.pageLoadId }
                                : {}),
                        }),
                    });
                    return (await response.json()) as { present?: unknown; reason?: unknown } | null;
                }
            );
            const present = typeof answer?.present === "boolean" ? answer.present : undefined;
            // "Not now" rather than "none": the person is not in the game's list of the room yet, Orbit or the place for it
            // could not be had for a moment. A later check may find the Brick; a plain "none" means there is nothing to bring
            const maybeLater =
                answer?.reason === "not_seen" ||
                answer?.reason === "orbit_unavailable" ||
                answer?.reason === "no_position";
            // While a Brick walks with its person here it is looked after: a Brick that dropped off the map (its connection
            // broke, the bot server restarted) is put back by the next sync, and Orbit hears the person is still here
            // The end of a visit changes nothing when it is answered: it stopped the looking after when it was sent
            if (options?.ending) return present;
            // An answer to a sync sent before the room or the visit changed: it says nothing about now (the looking after was
            // stopped since), so it neither stops the new room's looking after nor starts one for a visit that ended
            if (generation !== this.visitRecheckGeneration) return present;
            if (serial !== undefined && serial !== this.visitSyncSerial) return present;
            if (present === true) {
                this.visitRecheckMisses = 0;
                this.startVisitRecheck();
            } else if (present === false && options?.entry && maybeLater) {
                // Walking into a room, the Brick could not be put on the map yet: it is looked for again in a minute
                this.visitRecheckMisses = 0;
                this.startVisitRecheck();
            } else if (present === false) {
                // The bot server also says "not here" when it could not look (its room check failed for a moment): the
                // looking after stops only after a few such answers in a row, not on the first
                this.visitRecheckMisses += 1;
                if (!options?.recheck || this.visitRecheckMisses >= BotApiService.VISIT_RECHECK_MISSES)
                    // The looking after's own third miss ends it but does not void a walk in or Bring along still on its way: those
                    // are judged by their own count, so a "here" from one of them still starts the looking after again
                    this.stopVisitRecheck(!options?.recheck);
            }
            return present;
        } catch (error) {
            console.warn("Could not put the Brick beside you", error);
            // A walk in or a Bring along that could not be answered (a deadline, the bot server for a moment) is looked at again in a minute,
            // as an answer of "not here yet" is: unless the visit ended or another sync was sent since
            if (
                !options?.ending &&
                serial !== undefined &&
                serial === this.visitSyncSerial &&
                generation === this.visitRecheckGeneration
            )
                this.startVisitRecheck();
            return undefined;
        }
    }

    /** Where the player stands now, for a Brick that has to be put back beside them (the game's own, set once). */
    setOwnPlaceProvider(provider: (() => { x: number; y: number } | undefined) | undefined): void {
        this.ownPlaceProvider = provider;
    }

    private ownPlaceProvider: (() => { x: number; y: number } | undefined) | undefined;
    private visitRecheck: ReturnType<typeof setInterval> | undefined;
    private static readonly VISIT_RECHECK_MS = 60_000;
    /** "Not here" this many times in a row from the looking after, and it stops (about three minutes). */
    private static readonly VISIT_RECHECK_MISSES = 3;
    private visitRecheckMisses = 0;
    /** Counts each stop of the looking after, so a sync answered after a stop cannot change it. */
    private visitRecheckGeneration = 0;
    /** Counts the syncs that may change the looking after, so the answer of an older one is never the one that decides. */
    private visitSyncSerial = 0;

    private startVisitRecheck(): void {
        if (this.visitRecheck !== undefined) return;
        this.visitRecheck = setInterval(() => {
            const place = this.ownPlaceProvider?.();
            // Without a place the bot server would not put it back: tried again a minute on
            if (place) void this.syncVisitingBrick(place, { recheck: true });
        }, BotApiService.VISIT_RECHECK_MS);
    }

    private stopVisitRecheck(voidInFlight = true): void {
        if (voidInFlight) this.visitRecheckGeneration += 1;
        this.visitRecheckMisses = 0;
        if (this.visitRecheck === undefined) return;
        clearInterval(this.visitRecheck);
        this.visitRecheck = undefined;
    }

    /**
     * "Not now" on a Brick's suggestion (game #1996): kept with the person's account, so the same topic is not
     * suggested again in any chat or on any device. Throws when it could not be kept.
     */
    async declineBrickOffer(brickId: string, topic: string): Promise<void> {
        await this.fetchBotServer(`/api/bots/${encodeURIComponent(brickId)}/brick-offer`, {
            method: "POST",
            body: JSON.stringify({ topic }),
        });
    }

    /**
     * What the Brick for guests answers a guest's message (game #1997). The guest and the place are the game token's and
     * this room's: the request names neither. Answers with what the bot server said, `{ kind: "reply" | "limit" | "busy" | "failed" }`;
     * throws when it could not be asked at all (no bot server, no answer).
     */
    async guestBrickReply(request: {
        turnId: string;
        roomUrl: string;
        message: string;
        history: { from: "guest" | "brick"; text: string }[];
        saidNeedsAccount: boolean;
        files?: string[];
        note?: string;
    }): Promise<unknown> {
        try {
            // The session lookup, the request and the reading of the answer all stop at the deadline: a call that hangs anywhere in
            // them would hold back every later turn
            return await this.withDeadline(
                "The Brick for guests did not answer in time",
                GUEST_REPLY_TIMEOUT_MS,
                async (signal) => {
                    const response = await this.fetchBotServer("/api/guest-brick/reply", {
                        method: "POST",
                        body: JSON.stringify(request),
                        signal,
                    });
                    return (await response.json()) as unknown;
                }
            );
        } catch (error) {
            // A guest who must wait, or an answer that failed, comes with its own kind: it is the answer, not a fault
            const body = (error as { body?: unknown }).body;
            if (body && typeof body === "object" && "kind" in body) return body;
            throw error;
        }
    }

    /** What the Brick for guests takes now (plan v3): files, and voice notes. Nothing when it can't say. */
    async guestBrickTakes(): Promise<{ files: boolean; notes: boolean }> {
        try {
            const response = await this.fetchBotServer("/api/guest-brick/media", { method: "GET" });
            const data = (await response.json()) as { files?: unknown; notes?: unknown } | null;
            return { files: data?.files === true, notes: data?.notes === true };
        } catch {
            return { files: false, notes: false };
        }
    }

    /**
     * Whether the bot server takes a guest's chat in parts after sign-in (plan v3 section 7). False for a bot server from before,
     * which takes it as one message. Throws when the bot server can't be asked.
     */
    async botServerCarriesParts(): Promise<boolean> {
        let response: Response;
        try {
            response = await this.fetchBotServer("/api/guest-brick/media", { method: "GET" });
        } catch (error) {
            // A bot server from before has no such route at all
            if ((error as { status?: number }).status === 404) return false;
            throw error;
        }
        const data = (await response.json().catch(() => null)) as { carryParts?: unknown } | null;
        return data?.carryParts === true;
    }

    /** This device has the answer to a guest's voice note: its kept copy is deleted. */
    async guestBrickDelivered(delivery: string): Promise<void> {
        await this.fetchBotServer("/api/guest-brick/delivered", { method: "POST", body: JSON.stringify({ delivery }) });
    }

    /**
     * After signing in: asks Orbit whether the chat this device had as a guest was handed to this account (once, and only
     * to the device that held that guest id). `true` when it is this device's to bring along. Throws when Orbit could not be asked.
     */
    async takeGuestChat(guestId: string): Promise<boolean> {
        const response = await this.fetch("/api/bricks/default/guest-chat", {
            method: "POST",
            body: JSON.stringify({ guestId }),
        });
        return ((await response.json()) as { carried?: unknown } | null)?.carried === true;
    }

    /**
     * Has the bot server say one part of a guest's chat in the person's own chat with their Brick (game #1997, plan v3 section
     * 7), once. Answers `sent`, `already` (it was said already) or `wait` (their chat is not there yet: ask again in a moment).
     */
    async carryGuestChat(
        brickId: string,
        chatId: string,
        carryId: string,
        lines: GuestChatLine[],
        part?: { from: number; to: number; last: boolean }
    ): Promise<"sent" | "already" | "wait"> {
        const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(brickId)}/carried-chat`, {
            method: "POST",
            body: JSON.stringify({ chatId, carryId, lines, ...(part ? { part } : {}) }),
        });
        const result = ((await response.json()) as { result?: unknown } | null)?.result;
        if (result === "sent" || result === "already" || result === "wait") return result;
        throw new Error("The bot server answered with something the game does not understand");
    }

    /**
     * The one chat of this person and a bot (game #1995), asked by a device that has no chat with it yet, before it
     * makes one: the bot server answers with the chat they already have, "make it" (one device at a time is told so),
     * or "ask again in a moment". Undefined when it can't say (direct messages off, an older bot server, any error):
     * the caller then opens the chat the way it always did. No answer in time is "ask again in a moment": another
     * device may be making the chat right now, so this one never makes a second.
     */
    async askDirectChat(botId: string, chatId: string): Promise<unknown> {
        if (!this.botServerUrl) return undefined;
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Raced as well as aborted: the Orbit sign-in that comes first in a request does not listen for the abort
        const late = new Promise<unknown>((resolve) => {
            timer = setTimeout(() => {
                stop.abort();
                resolve({ wait: true });
            }, DIRECT_CHAT_TIMEOUT_MS);
        });
        const asking = (async () => {
            try {
                const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(botId)}/direct-chat`, {
                    method: "POST",
                    body: JSON.stringify({ chatId }),
                    signal: stop.signal,
                });
                return (await response.json()) as unknown;
            } catch {
                return undefined;
            }
        })();
        return Promise.race([asking, late]).finally(() => {
            clearTimeout(timer);
        });
    }

    /**
     * Save the bot's own model on its AI key (Orbit #575). Sent to Orbit itself: the bot server's save of a bot's
     * settings doesn't carry a model. The bot server asks Orbit for the model each time the bot replies.
     */
    async saveBotModel(id: string, aiModel: string): Promise<void> {
        await this.fetch(`/api/bots/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify({ aiModel }),
        });
    }

    /**
     * Delete a bot
     */
    async deleteBot(id: string): Promise<void> {
        await this.fetch(`/api/bots/${id}`, {
            method: "DELETE",
        });
    }

    /**
     * The player's game token. The bot server checks it on the routes every player uses (room enter/leave, a bot's
     * feelings), guests included.
     */
    getGameToken(): string | null {
        return this.gameToken?.userAccessToken ?? null;
    }

    /**
     * Headers for reading a bot's feelings about the local player: the game token, plus the Orbit session when the
     * person is signed in (the bot server asks for it to know the feelings are about them).
     */
    async getEmotionsHeaders(): Promise<Record<string, string>> {
        const headers: Record<string, string> = {};
        const gameToken = this.getGameToken();
        if (gameToken) {
            headers["X-WA-Auth"] = gameToken;
        }
        try {
            const sessionToken = await this.getAdminApiSessionToken();
            if (sessionToken) {
                headers.Authorization = `Bearer ${sessionToken}`;
            }
        } catch {
            // No session (a guest): the game token alone is enough for them.
        }
        return headers;
    }

    /**
     * Call bot-server API (for spawning/despawning bots)
     * Note: room-enter/leave only need the game token, so guests can spawn bots too
     * Uses Admin API session tokens (same as Admin API) for authenticated endpoints
     */
    private async fetchBotServer(endpoint: string, options: RequestInit = {}): Promise<Response> {
        if (!this.botServerUrl) {
            throw new Error("BotApiService not initialized. Missing botServerUrl.");
        }

        // Which Orbit account and bot server this request started with, taken before anything is waited for (as in fetch())
        const startedWith = this.timeZoneGeneration;
        const origin = this.botServerUrl;

        // Try to get Admin API session token first (preferred method)
        const sessionToken = await this.getAdminApiSessionToken();

        if (startedWith !== this.timeZoneGeneration || origin !== this.botServerUrl) {
            throw new Error("The game moved to another Orbit or account before this request went out.");
        }

        const url = `${origin}${endpoint}`;
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
            ...(options.headers as Record<string, string>),
        };
        // Room enter/leave, Summon, "may I?" and the Brick for guests are for every player, guests included: the game token is enough for them.
        const isPublicRoomLifecycle =
            endpoint === "/api/bots/room-enter" ||
            endpoint === "/api/bots/room-leave" ||
            endpoint === "/api/guest-brick/reply" ||
            endpoint === "/api/guest-brick/media" ||
            endpoint === "/api/guest-brick/delivered" ||
            /^\/api\/bots\/[^/]+\/(summon|access)$/.test(endpoint);
        const gameToken = this.getGameToken();
        if (gameToken) {
            headers["X-WA-Auth"] = gameToken;
        }

        if (sessionToken) {
            headers.Authorization = `Bearer ${sessionToken}`;
        } else if (!isPublicRoomLifecycle) {
            throw new Error("BotApiService not initialized. Missing Orbit session.");
        }

        const response = await fetch(url, {
            ...options,
            headers,
        });

        if (!response.ok) {
            const errorText = await response.text();
            const { isSessionExpired } = this.readBotServerRefusal(response.status, errorText);

            // If 401 and we were using session token, clear it and try to refresh
            // Only for the account the request started with: the cache now belongs to the one the game is on
            if (response.status === 401 && sessionToken && startedWith === this.timeZoneGeneration) {
                if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                    console.warn(
                        "[BotApiService] Bot server session token may be expired, clearing cache and refreshing"
                    );
                }
                sessionStorage.removeItem(SESSION_KEY);
                sessionStorage.removeItem(SESSION_EXPIRES_KEY);

                // If we have accessToken, try to fetch a new session token and retry
                if (this.accessToken) {
                    const newToken = await this.fetchSessionTokenFromAdminApi();
                    // Asking for the session took time too: the request goes back only to the bot server it started with, and only
                    // while the game is still on the account it started with
                    if (newToken && startedWith === this.timeZoneGeneration) {
                        const retryHeaders = { ...headers, Authorization: `Bearer ${newToken}` };

                        const retryResponse = await fetch(url, {
                            ...options,
                            headers: retryHeaders,
                        });

                        if (retryResponse.ok) {
                            return retryResponse;
                        }
                        // The renewed session was taken and the bot server gave its own answer (the owner's refusal, say): that is
                        // the answer, not "your session has expired"
                        if (retryResponse.status !== 401) {
                            throw this.botServerFailure(retryResponse.status, await retryResponse.text());
                        }
                    }
                }
            }

            // Create a more specific error for session expiration
            if (isSessionExpired || response.status === 401) {
                const authError = new Error(
                    sessionToken
                        ? "Your session has expired. Please re-authenticate to continue managing Bricks."
                        : "Authentication failed. Please ensure you are logged in."
                ) as AuthError;
                authError.isAuthError = true;
                authError.isSessionExpired = isSessionExpired;
                authError.status = response.status;
                throw authError;
            }

            throw this.botServerFailure(response.status, errorText);
        }

        return response;
    }

    /** What a refusal of the bot server says: its words, whether the session is what it refused, its code and its whole body. */
    private readBotServerRefusal(
        status: number,
        errorText: string
    ): { message: string; isSessionExpired: boolean; code: string | undefined; body: unknown } {
        let message = `Bot-server API error: ${status}`;
        let isSessionExpired = false;
        let code: string | undefined;
        let body: unknown;
        try {
            const errorJson = JSON.parse(errorText);
            body = errorJson;
            message = errorJson.message || errorJson.error || message;
            code = typeof errorJson.code === "string" ? errorJson.code : undefined;
            // Check if it's a session expiration error
            if (
                message.toLowerCase().includes("session expired") ||
                message.toLowerCase().includes("session invalid") ||
                message.toLowerCase().includes("invalid or expired session token")
            ) {
                isSessionExpired = true;
            }
        } catch {
            message = errorText || message;
        }
        return { message, isSessionExpired, code, body };
    }

    private botServerFailure(status: number, errorText: string): Error {
        const { message, code, body } = this.readBotServerRefusal(status, errorText);
        const failure = new Error(message) as Error & { status?: number; code?: string; body?: unknown };
        failure.status = status;
        failure.code = code;
        // What the bot server answered with, for a caller that reads more than its message (a hello that is used up says until when)
        failure.body = body;
        return failure;
    }

    /**
     * Notify bot-server that a player entered a room (spawns bots)
     */
    async notifyRoomEnter(roomId?: string): Promise<{ botsSpawned: number }> {
        const id = roomId || this.roomId;
        if (!id) {
            throw new Error("roomId is required");
        }

        try {
            const response = await this.fetchBotServer("/api/bots/room-enter", {
                method: "POST",
                body: JSON.stringify({ roomId: id }),
            });
            return response.json();
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error notifying room enter:", error);
            }
            // Don't throw - bot spawning failure shouldn't break the game
            return { botsSpawned: 0 };
        }
    }

    /**
     * Notify bot-server that a player left a room (verification will despawn bots if room is empty)
     */
    async notifyRoomLeave(roomId?: string): Promise<{ botsActive: number }> {
        const id = roomId || this.roomId;
        if (!id) {
            throw new Error("roomId is required");
        }

        try {
            const response = await this.fetchBotServer("/api/bots/room-leave", {
                method: "POST",
                body: JSON.stringify({ roomId: id }),
            });
            return response.json();
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error notifying room leave:", error);
            }
            // Don't throw - bot despawning failure shouldn't break the game
            return { botsActive: 0 };
        }
    }

    /**
     * Spawn a specific bot immediately (called when bot is created)
     */
    async spawnBot(botId: string, roomId?: string): Promise<{ spawned: boolean; reason?: string }> {
        const id = roomId || this.roomId;
        if (!id) {
            throw new Error("roomId is required");
        }

        try {
            const response = await this.fetchBotServer("/api/bots/spawn", {
                method: "POST",
                body: JSON.stringify({ botId, roomId: id }),
            });
            return response.json();
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error spawning bot:", error);
            }
            return { spawned: false, reason: String(error) };
        }
    }

    /**
     * Despawn a specific bot immediately (called when bot is deleted)
     */
    async despawnBot(botId: string, roomId?: string): Promise<{ despawned: boolean; reason?: string }> {
        const id = roomId || this.roomId;

        try {
            const response = await this.fetchBotServer("/api/bots/despawn", {
                method: "POST",
                body: JSON.stringify({ botId, roomId: id }),
            });
            return response.json();
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error despawning bot:", error);
            }
            return { despawned: false, reason: String(error) };
        }
    }

    /**
     * Update a running bot's configuration (live update)
     * This is called when bot config changes in the editor
     */
    async updateRunningBot(
        botId: string,
        updates: {
            position?: { x: number; y: number };
            behaviorConfig?: Record<string, unknown>;
            behaviorType?: string;
            /** Put a route bot on stop 1 to start its route again (Done after editing the route). */
            restartRoute?: boolean;
        }
    ): Promise<{ updated: boolean; reason?: string; changes?: string[] }> {
        try {
            const response = await this.fetchBotServer(`/api/bots/${botId}/update`, {
                method: "POST",
                body: JSON.stringify(updates),
            });
            return response.json();
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error updating running bot:", error);
            }
            return { updated: false, reason: String(error) };
        }
    }

    /**
     * Summon a bot to the player's position
     * The bot will pathfind to the player, stop at their position, and initiate a bubble
     * When the player leaves, the bot will return to its original position
     * Never throws: a refusal comes back as `failure`, so the caller can tell the player why.
     */
    async summonBot(botId: string, playerUuid: string, playerX: number, playerY: number): Promise<SummonResult> {
        try {
            const response = await this.fetchBotServer(`/api/bots/${botId}/summon`, {
                method: "POST",
                body: JSON.stringify({
                    playerUuid,
                    playerX,
                    playerY,
                }),
            });
            const body = (await response.json()) as { summoned?: boolean } | null;
            return body?.summoned === false ? { summoned: false, failure: "failed" } : { summoned: true };
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error summoning bot:", error);
            }
            // The owner's limits (or Orbit not answering) come back as a line meant for the person: pass it on as it is
            const failure = classifySummonFailure(error);
            if ((failure === "not_allowed" || failure === "cannot_check") && error instanceof Error) {
                return { summoned: false, failure, reason: error.message };
            }
            return { summoned: false, failure };
        }
    }

    /**
     * Call a bot (game #2004): the bot server opens the bot's call-only connection and joins the call's private space,
     * and answers with the space's name for this browser to join. The owner's "Call" rule is checked there (Orbit).
     * Never throws: a refusal comes back as `failure`, so the caller can tell the person why.
     */
    async startCall(botId: string, playerUuid: string, callId?: string): Promise<CallResult> {
        try {
            const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(botId)}/call`, {
                method: "POST",
                body: JSON.stringify({ playerUuid, callId }),
            });
            const body = (await response.json()) as { started?: unknown; spaceName?: unknown } | null;
            if (body?.started === true && typeof body.spaceName === "string" && body.spaceName !== "") {
                return { started: true, spaceName: body.spaceName };
            }
            return { started: false, failure: "failed" };
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error calling bot:", error);
            }
            const failure = classifyCallFailure(error);
            if ((failure === "not_allowed" || failure === "cannot_check") && error instanceof Error) {
                return { started: false, failure, reason: error.message };
            }
            return { started: false, failure };
        }
    }

    /**
     * The person hangs up: the bot leaves the call. Never throws: the bot also leaves when this browser does.
     * `callId` is the one the call was started with: only that call is ended, so a hang-up that arrives late cannot end
     * a newer call of the same person with the same bot.
     */
    async endCall(botId: string, playerUuid: string, callId?: string): Promise<boolean> {
        try {
            const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(botId)}/call/end`, {
                method: "POST",
                body: JSON.stringify({ playerUuid, callId }),
            });
            return ((await response.json()) as { ended?: unknown } | null)?.ended === true;
        } catch {
            return false;
        }
    }

    /**
     * Get available AI providers (for bot editor UI)
     */
    async getAvailableAIProviders(enabled: boolean = true): Promise<
        Array<{
            providerId: string;
            name: string;
            type: string;
            enabled: boolean;
            model: string;
            supportsStreaming: boolean;
            supportsVision: boolean | null;
            visionModel: string | null;
            defaultVision: boolean;
        }>
    > {
        try {
            const response = await this.fetchBotServer(`/api/bots/ai-providers?enabled=${enabled}`, {
                method: "GET",
            });
            return response.json();
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error getting AI providers:", error);
            }
            return [];
        }
    }

    // ─── Who may use a bot ────────────────────────────────────────────────────────────

    /**
     * Whether the local player may do this with a bot, asked of the bot server (which asks Orbit): the game uses it to
     * hide Summon and Message from people the owner has refused. `allowed: null` means it could not be found out (a
     * guest with no Orbit session, Orbit not answering): Summon then shows, and the real answer comes when it is used;
     * Message only shows on a yes, since the bot could not answer a chat it cannot check either.
     * `playerUuid` is who is asking. A signed-in player whose Orbit session did not come along is then told so
     * (`signIn`) instead of being asked about as a guest.
     */
    /** Whether a bot hears voice notes (its chat shows the mic only on a yes); null when that could not be found out. */
    async getBotHears(botId: string): Promise<boolean | null> {
        if (!this.botServerUrl) return null;
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Raced as well as aborted: the Orbit sign-in that comes first in a request does not listen for the abort
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => {
                stop.abort();
                resolve(null);
            }, DM_STATUS_TIMEOUT_MS);
        });
        const asking = (async () => {
            try {
                const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(botId)}/hears`, {
                    signal: stop.signal,
                });
                const data = (await response.json()) as { hears?: unknown };
                return typeof data.hears === "boolean" ? data.hears : null;
            } catch {
                return null;
            }
        })();
        return Promise.race([asking, late]).finally(() => {
            clearTimeout(timer);
        });
    }

    async getBotAccess(
        botId: string,
        action: "summon" | "chat" | "dm" | "call",
        playerUuid?: string
    ): Promise<BotAccessAnswer> {
        // A bot server or sign-in that stalls must not hold the Summon button back: after a few seconds it is "unknown"
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const unknown = new Promise<{ allowed: null }>((resolve) => {
            timer = setTimeout(() => {
                stop.abort();
                resolve({ allowed: null });
            }, ACCESS_CHECK_TIMEOUT_MS);
        });
        return Promise.race([this.askBotAccess(botId, action, playerUuid, stop.signal), unknown]).finally(() => {
            clearTimeout(timer);
        });
    }

    private async askBotAccess(
        botId: string,
        action: "summon" | "chat" | "dm" | "call",
        playerUuid: string | undefined,
        signal: AbortSignal
    ): Promise<BotAccessAnswer> {
        try {
            const response = await this.fetchBotServer(`/api/bots/${encodeURIComponent(botId)}/access`, {
                method: "POST",
                body: JSON.stringify(playerUuid ? { action, playerUuid } : { action }),
                signal,
            });
            const body = (await response.json()) as { allowed?: unknown; reason?: unknown };
            if (body.allowed === true) return { allowed: true };
            if (body.allowed === false) {
                return { allowed: false, reason: typeof body.reason === "string" ? body.reason : "" };
            }
            return { allowed: null };
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.warn("[BotApiService] Could not check bot access:", error);
            }
            // The server could not tell who this is without their Orbit session: they need to sign in again
            if ((error as { code?: unknown } | undefined)?.code === "not_you") return { allowed: null, signIn: true };
            return { allowed: null };
        }
    }

    /**
     * Run one request about who may use a bot, and give up when Orbit does not answer. The page queues these one after
     * another, so a request that hangs would otherwise hold back every change after it.
     */
    private async withPermissionsTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Raced as well as aborted: the Orbit sign-in that comes first in a request does not listen for the abort
        const late = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                stop.abort();
                reject(new Error("Orbit did not answer in time. Check again in a moment."));
            }, PERMISSIONS_TIMEOUT_MS);
        });
        const running = run(stop.signal);
        // When the timeout wins, the request that was left behind may still fail later: nobody waits for it
        running.catch(() => undefined);
        try {
            return await Promise.race([running, late]);
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * A bot's usage for the people who manage it (Orbit #491): who chatted by name, how much and when, never what they
     * said. Days are the viewer's own days.
     */
    async getBotUsage(botId: string, range: UsageRange, timeZone: string): Promise<BotUsage> {
        return this.withPermissionsTimeout(async (signal) => {
            const query = `range=${encodeURIComponent(range)}&tz=${encodeURIComponent(timeZone)}`;
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/usage?${query}`, { signal });
            return readBotUsage(await response.json());
        });
    }

    /**
     * "Ask <bot>'s maker" on the reply limit card (#1159): tells the bot's maker that this person wants more replies, as
     * a count, never who. True once Orbit has it (also when this person already asked in this window).
     */
    async askBotMaker(botId: string): Promise<boolean> {
        try {
            await this.fetch(`/api/bots/${encodeURIComponent(botId)}/limit-ask`, { method: "POST", body: "{}" });
            return true;
        } catch {
            return false;
        }
    }

    /** Who may use this bot: Private bot, the line refused people hear, every rule, and the roles a rule can name */
    async getBotPermissions(botId: string): Promise<BotPermissions> {
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/permissions`, { signal });
            return readPermissions(await response.json());
        });
    }

    /** Private bot and the line refused people hear; only what is sent changes. Answers with all of it. */
    async saveBotPermissions(
        botId: string,
        change: { privateBot?: boolean; refusalReply?: string | null }
    ): Promise<BotPermissions> {
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/permissions`, {
                method: "PUT",
                body: JSON.stringify(change),
                signal,
            });
            return readPermissions(await response.json());
        });
    }

    /** Bot chat telemetry of this bot: whether it is on, and whether its universe has turned it off for every bot */
    async getBotTelemetry(botId: string): Promise<BotTelemetry> {
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/privacy`, { signal });
            return readTelemetry(await response.json());
        });
    }

    /** Turn bot chat telemetry on (the bot follows its universe again) or off for this bot. Answers with how it stands. */
    async saveBotTelemetry(botId: string, on: boolean): Promise<BotTelemetry> {
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/privacy`, {
                method: "PUT",
                body: JSON.stringify({ choice: on ? "follow" : "private" }),
                signal,
            });
            return readTelemetry(await response.json());
        });
    }

    /**
     * Set a role's or a person's No / Default / Yes for this bot. Only the actions named change; a row that does not
     * exist yet is added. A person is named by their identifier (what the members search gives).
     */
    async saveBotRule(
        botId: string,
        subject: { roleId: string } | { identifier: string } | { userId: string },
        values: Partial<Record<RuleAction, RuleValue>>
    ): Promise<BotRule> {
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/permissions/rules`, {
                method: "PUT",
                body: JSON.stringify({ ...subject, ...values }),
                signal,
            });
            const rule = readRule(await response.json());
            if (!rule) throw new Error("Orbit answered with something the game does not understand");
            return rule;
        });
    }

    /** Take a role's or a person's row off this bot: they follow the roles again */
    async deleteBotRule(botId: string, subject: { roleId: string } | { userId: string }): Promise<void> {
        const query =
            "roleId" in subject
                ? `roleId=${encodeURIComponent(subject.roleId)}`
                : `userId=${encodeURIComponent(subject.userId)}`;
        await this.withPermissionsTimeout((signal) =>
            this.fetch(`/api/bots/${encodeURIComponent(botId)}/permissions/rules?${query}`, {
                method: "DELETE",
                signal,
            })
        );
    }

    // ─── MCP Server management ──────────────────────────────────────────────────────

    /**
     * Discover OAuth endpoints for an MCP server URL.
     * Uses the BotApiService's fetch for consistent auth (session token, JWT fallback, session refresh).
     */
    async discoverMcpOAuthEndpoints(
        serverUrl: string,
        callbackUrl: string,
        signal?: AbortSignal
    ): Promise<{
        discovered: boolean;
        authorizeUrl?: string;
        tokenUrl?: string;
        clientId?: string;
        clientSecret?: string;
        scopesSupported?: string[];
        registrationStatus?: string;
        /** The name the app's address gives it, and who runs its sign-in page, for "Add your own app" */
        name?: string;
        signsInWith?: string;
        revocationUrl?: string | null;
    }> {
        if (!this.isInitialized()) throw new Error("BotApiService not initialized");
        const response = await this.fetch(
            `/api/mcp/oauth-discover?serverUrl=${encodeURIComponent(serverUrl)}&callbackUrl=${encodeURIComponent(
                callbackUrl
            )}`,
            { signal }
        );
        return response.json();
    }

    async startOAuth(botId: string, serverId: string, redirectUrl: string, callbackUrl?: string): Promise<string> {
        if (!this.isInitialized()) throw new Error("BotApiService not initialized");
        let endpoint = `/api/bots/${botId}/mcp-servers/${serverId}/oauth/start?redirectUrl=${encodeURIComponent(
            redirectUrl
        )}`;
        if (callbackUrl) {
            endpoint += `&callbackUrl=${encodeURIComponent(callbackUrl)}`;
        }
        const response = await this.fetch(endpoint);
        const data = await response.json();
        if (!data.authorizeUrl) {
            throw new Error("OAuth start failed: server did not return an authorization URL");
        }
        return data.authorizeUrl;
    }

    /**
     * Get MCP servers for a bot
     */
    async getBotMcpServers(botId: string): Promise<McpServer[]> {
        try {
            const response = await this.fetch(`/api/bots/${botId}/mcp-servers`, {
                method: "GET",
            });
            const data = await response.json();
            return Array.isArray(data) ? data : [];
        } catch (error) {
            if (process.env.NODE_ENV === "development" || process.env.ENABLE_BOT_DEBUG === "true") {
                console.error("[BotApiService] Error getting MCP servers:", error);
            }
            throw error;
        }
    }

    /**
     * Create an MCP server for a bot
     */
    async createBotMcpServer(botId: string, data: CreateMcpServerDto): Promise<McpServer> {
        const response = await this.fetch(`/api/bots/${botId}/mcp-servers`, {
            method: "POST",
            body: JSON.stringify(data),
        });
        return response.json();
    }

    /**
     * Update an MCP server for a bot
     */
    async updateBotMcpServer(botId: string, id: string, data: Partial<CreateMcpServerDto>): Promise<McpServer> {
        const response = await this.fetch(`/api/bots/${botId}/mcp-servers/${id}`, {
            method: "PATCH",
            body: JSON.stringify(data),
        });
        return response.json();
    }

    /**
     * Delete an MCP server for a bot
     */
    async deleteBotMcpServer(botId: string, id: string): Promise<void> {
        await this.fetch(`/api/bots/${botId}/mcp-servers/${id}`, {
            method: "DELETE",
        });
    }

    /**
     * Test connection to an MCP server and return tool names
     */
    async testBotMcpServer(botId: string, id: string): Promise<McpServerTestResponse> {
        const response = await this.fetch(`/api/bots/${botId}/mcp-servers/${id}/test`, {
            method: "POST",
        });
        return response.json();
    }

    /**
     * Ask the bot server to read a tool server's whole list now and save it to Orbit with a suggested heading per tool
     * (#1654). Testing a server only asks Orbit whether the server answers: this is what puts its tools on the server's page.
     */
    async refreshMcpServerTools(
        botId: string,
        serverId: string
    ): Promise<{ tools: number; saved: "saved" | "unchanged" | "skipped" }> {
        const response = await this.fetchBotServer(
            `/api/bots/${encodeURIComponent(botId)}/mcp-servers/${encodeURIComponent(serverId)}/refresh-tools`,
            { method: "POST" }
        );
        return response.json();
    }

    /** One server's tools with where each sits, who confirmed it, and the choice under each heading (Orbit #738) */
    async getMcpServerTools(botId: string, serverId: string): Promise<ServerTools> {
        // `actions=1`: a ready-made App's grant on a Brick comes as the App's own actions (kind "appActions") once Orbit has its list
        const response = await this.fetch(
            `/api/bots/${encodeURIComponent(botId)}/mcp-servers/${encodeURIComponent(serverId)}/tools?actions=1`
        );
        return readServerTools(await response.json());
    }

    /** An App action's own choice over its heading's (Right away, Asks first or Off); null follows the heading again. */
    async setMcpToolSetting(
        botId: string,
        serverId: string,
        toolId: string,
        setting: Setting | null
    ): Promise<ServerTools> {
        // A deadline, so an answer that never ends cannot keep the screen's controls waiting
        return this.withPermissionsTimeout(async (signal) => {
            const response = await this.fetch(
                `/api/bots/${encodeURIComponent(botId)}/mcp-servers/${encodeURIComponent(
                    serverId
                )}/tools/${encodeURIComponent(toolId)}`,
                { method: "PATCH", body: JSON.stringify({ setting }), signal }
            );
            return readServerTools(await response.json());
        });
    }

    /** Move one tool under another heading. It follows that heading's choice from then on. */
    async moveMcpTool(botId: string, serverId: string, toolId: string, heading: Heading): Promise<ServerTools> {
        const response = await this.fetch(
            `/api/bots/${encodeURIComponent(botId)}/mcp-servers/${encodeURIComponent(
                serverId
            )}/tools/${encodeURIComponent(toolId)}`,
            { method: "PATCH", body: JSON.stringify({ heading }) }
        );
        return readServerTools(await response.json());
    }

    /** Confirm all of a server's tools, as the list looked when the person saw it (Orbit refuses if it moved since) */
    async confirmMcpTools(botId: string, serverId: string, policyRevision: number): Promise<ServerTools> {
        const response = await this.fetch(
            `/api/bots/${encodeURIComponent(botId)}/mcp-servers/${encodeURIComponent(serverId)}/tools/confirm`,
            { method: "POST", body: JSON.stringify({ policyRevision }) }
        );
        return readServerTools(await response.json());
    }

    /** What the bot does under each heading on one server; only the headings sent change */
    async saveMcpServerSettings(
        botId: string,
        serverId: string,
        change: Partial<Record<Heading, Setting>>
    ): Promise<ServerTools> {
        const response = await this.fetch(
            `/api/bots/${encodeURIComponent(botId)}/mcp-servers/${encodeURIComponent(serverId)}/policy`,
            { method: "PUT", body: JSON.stringify(change) }
        );
        return readServerTools(await response.json());
    }

    /** Asking for approvals: how long a card waits, and when the bot asks beyond a tool's heading (Orbit #738) */
    async getBotToolSettings(botId: string): Promise<BotToolSettings> {
        const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/tool-settings`);
        return readBotToolSettings(await response.json());
    }

    /** Only what is sent changes. Answers with all of it. */
    async saveBotToolSettings(botId: string, change: Partial<BotToolSettings>): Promise<BotToolSettings> {
        const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/tool-settings`, {
            method: "PUT",
            body: JSON.stringify(change),
        });
        return readBotToolSettings(await response.json());
    }

    /** Who is allowed more right now on this bot (Orbit #803): the remembered approvals that are still alive */
    async getAllowedMore(botId: string): Promise<AllowedMore[]> {
        const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/action-grants`);
        return readAllowedMore(await response.json());
    }

    /** End all: every remembered approval of this bot ends, so the next change asks again. Answers how many ended. */
    async endAllowedMore(botId: string): Promise<number> {
        const response = await this.fetch(`/api/bots/${encodeURIComponent(botId)}/action-grants/end-all`, {
            method: "POST",
        });
        const ended = ((await response.json()) as { ended?: unknown } | null)?.ended;
        return typeof ended === "number" ? ended : 0;
    }
}

// ─── MCP Server Types ─────────────────────────────────────────────────────────────

export interface McpServer {
    id: string;
    name: string;
    serverUrl: string;
    authType: "none" | "bearer" | "api-key" | "oauth";
    authConfig?: string;
    oauthConnected?: boolean;
    headers?: Record<string, string>;
    enabled: boolean;
    /** An old server whose tools nobody has checked yet: it works in text as it did (Orbit #738) */
    notCheckedYet?: boolean;
    lastTestedAt?: string | null;
    /** When the bot server saw this server refuse the bot's sign-in, or not answer (Orbit #821, game #1819); null when not */
    signInLostAt?: string | null;
    noAnswerAt?: string | null;
    /** When a lost sign-in was made again (a Reconnect or a new key) */
    reconnectedAt?: string | null;
    lastTestResult?: {
        success: boolean;
        toolCount: number;
        toolNames: string[];
        error: string | null;
    } | null;
    createdAt: string;
}

export interface CreateMcpServerDto {
    name: string;
    serverUrl: string;
    authType: "none" | "bearer" | "api-key" | "oauth";
    authConfig?: string;
    headers?: Record<string, string>;
}

export interface McpServerTestResponse {
    success: boolean;
    toolCount: number;
    toolNames: string[];
    error?: string | null;
}

export interface McpServerTestResult {
    success: boolean;
    tools: Array<{ name: string; description?: string }>;
    error?: string;
}

// Export singleton instance
export const botApiService = new BotApiService();
