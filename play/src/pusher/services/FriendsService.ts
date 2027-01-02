import type { AxiosRequestConfig } from "axios";
import axios, { isAxiosError } from "axios";
import { z } from "zod";
import { ADMIN_API_TOKEN, ADMIN_API_URL } from "../enums/EnvironmentVariable";

export const FRIEND_ACTIONS = [
    "request",
    "accept",
    "ignore",
    "cancel",
    "remove",
    "block",
    "unblock",
    // The everyday Block and its undo: their friend requests stop, nothing else changes in Orbit
    "block_requests",
    "unblock_requests",
] as const;
export type FriendAction = (typeof FRIEND_ACTIONS)[number];

export function isFriendAction(action: string): action is FriendAction {
    return (FRIEND_ACTIONS as readonly string[]).includes(action);
}

export const FRIEND_SEARCH_MIN_LENGTH = 2;
export const FRIEND_SEARCH_MAX_LENGTH = 64;
export const FRIEND_PLACES_MAX_URIS = 50;

/**
 * A friends request the admin (Orbit) refused, or that cannot be made at all.
 * `code` is what the front shows a message for (sign_in_required, blocked, no_shared_world...).
 * `status` is the HTTP status of Orbit's refusal; undefined when Orbit was not called.
 */
export class FriendsError extends Error {
    constructor(public readonly code: string, public readonly status?: number) {
        super(code);
        this.name = "FriendsError";
    }
}

export const OrbitFriendsList = z.object({
    friends: z.array(
        z.object({
            uuid: z.string(),
            name: z.string().nullable(),
            chatId: z.string().nullable(),
            // Their Woka layers, bottom first. Missing from an Orbit that does not send them yet.
            characterTextures: z.array(z.object({ id: z.string(), url: z.string() })).optional(),
            shareLocation: z.boolean(),
            since: z.string().nullable(),
            lastSeenAt: z.string().nullable(),
        })
    ),
    incoming: z.array(
        z.object({
            uuid: z.string(),
            name: z.string().nullable(),
            // Orbit no longer sends it on a request (it is built from the person's email); an older Orbit still does.
            chatId: z.string().nullable().optional(),
            // Their Woka layers, bottom first. Missing from an Orbit that does not send them yet.
            characterTextures: z.array(z.object({ id: z.string(), url: z.string() })).optional(),
            sharedWorld: z.string().nullable(),
            // Where and when you last shared a bubble with them. Missing from an Orbit that does not say yet.
            met: z.object({ room: z.string(), at: z.string() }).nullable().optional(),
            requestedAt: z.string(),
        })
    ),
    outgoing: z.array(
        z.object({
            uuid: z.string(),
            name: z.string().nullable(),
            chatId: z.string().nullable().optional(),
            characterTextures: z.array(z.object({ id: z.string(), url: z.string() })).optional(),
            sentAt: z.string(),
        })
    ),
    blocked: z.array(
        z.object({
            uuid: z.string(),
            name: z.string().nullable(),
        })
    ),
    // Missing from an Orbit that does not send it yet.
    requestBlocked: z.array(z.string()).optional(),
    readAt: z.number().optional(),
});
export type OrbitFriendsList = z.infer<typeof OrbitFriendsList>;

/** An everyday choice's place among the others: passed to Orbit as the page sent it. */
export interface ChoiceFrom {
    device?: string;
    seq?: number;
    seen?: number;
}

const OrbitFriendAction = z.object({ relationship: z.string() });

const OrbitFriendSearch = z.object({
    results: z.array(
        z.object({
            uuid: z.string(),
            name: z.string().nullable(),
            // Missing from an Orbit that does not send it yet.
            chatId: z.string().nullable().optional(),
            // Their Woka layers, bottom first. Missing from an Orbit that does not send them yet.
            characterTextures: z.array(z.object({ id: z.string(), url: z.string() })).optional(),
            universes: z.array(z.string()),
            relationship: z.string(),
        })
    ),
});
export type OrbitFriendSearch = z.infer<typeof OrbitFriendSearch>;

export const OrbitFriendSettings = z.object({
    ringFrom: z.string(),
    friendRequestsFrom: z.string(),
    findableByName: z.boolean(),
    friendsSeeLocation: z.boolean(),
});
export type OrbitFriendSettings = z.infer<typeof OrbitFriendSettings>;

const OrbitFriendSettingsAnswer = z.object({ settings: OrbitFriendSettings });

/** Display names of a room, for a friend's session. */
export const FriendPlace = z.object({
    universe: z.string(),
    world: z.string(),
    room: z.string(),
    // House rules there: invites don't arrive; someone inside shows as in the world, never the room.
    quiet: z.boolean().optional(),
    hideRoomName: z.boolean().optional(),
});
export type FriendPlace = z.infer<typeof FriendPlace>;

const OrbitFriendPlaces = z.object({ places: z.record(z.string(), FriendPlace.nullable()) });

/** How the acting user stands with another player, and the other player's choices that matter for a ring. */
export const OrbitFriendRelationship = z.object({
    // none | friends | request_sent | request_received | blocked_by_me | blocked_by_them
    relationship: z.string(),
    // Both are members of one world. Missing from an Orbit that does not say yet.
    sharedWorld: z.boolean().optional(),
    target: z.object({
        ringFrom: z.string(),
        friendsSeeLocation: z.boolean(),
    }),
});
export type OrbitFriendRelationship = z.infer<typeof OrbitFriendRelationship>;

/** "Add a friend": the player's own link code and the signed-in people they've shared a bubble with. */
export const OrbitFriendsMet = z.object({
    linkCode: z.string(),
    people: z.array(
        z.object({
            uuid: z.string(),
            name: z.string().nullable(),
            characterTextures: z.array(z.object({ id: z.string(), url: z.string() })),
            room: z.string(),
            metAt: z.string(),
            relationship: z.string(),
        })
    ),
});
export type OrbitFriendsMet = z.infer<typeof OrbitFriendsMet>;

/** Whose friend link a code is: their player card. */
export const OrbitFriendLink = z.object({
    found: z.boolean(),
    uuid: z.string(),
    name: z.string().nullable(),
    characterTextures: z.array(z.object({ id: z.string(), url: z.string() })),
    visitCardUrl: z.string(),
    relationship: z.string(),
});
export type OrbitFriendLink = z.infer<typeof OrbitFriendLink>;

const OrbitMessageFirst = z.object({ chatId: z.string() });
/** Which level of the place a rule comes from. Missing from an Orbit that only says `setBy`. */
const OrbitRuleLevel = z.enum(["universe", "world", "room"]).nullable().optional();
/** The house rules of one room, as Orbit words them for the player or guest in it. */
export const OrbitHouseRules = z.object({
    roomName: z.string(),
    worldName: z.string(),
    universeName: z.string(),
    setBy: z.enum(["universe", "world"]),
    ringsBy: OrbitRuleLevel,
    friendRequestsBy: OrbitRuleLevel,
    findByNameBy: OrbitRuleLevel,
    hideRoomNameBy: OrbitRuleLevel,
    rings: z.enum(["off", "members"]).nullable(),
    ringsMembersOf: z.string(),
    friendRequests: z.enum(["off", "members"]).nullable(),
    friendRequestsMembersOf: z.string(),
    findByNameOff: z.boolean(),
    hideRoomName: z.boolean(),
    elsewhere: z.enum(["friends", "friends_and_members"]).nullable(),
});
export type OrbitHouseRules = z.infer<typeof OrbitHouseRules>;

const OrbitHouseRulesAnswer = z.object({ rules: OrbitHouseRules.nullable() });
// ok | off (a quiet room, world or universe) | members (only members of the place may)
const OrbitRingReach = z.object({ rings: z.enum(["ok", "off", "members"]) });
export type RingReach = z.infer<typeof OrbitRingReach>["rings"];

/**
 * An Orbit from before house rules has no house-rules routes: its web framework answers 404, saying who it is, and no
 * place has rules there. Any other 404 (a proxy while Orbit is being redeployed, say) is not an answer: the lookup
 * failed. Orbit's own refusals carry an error code and are not this either.
 */
function withoutHouseRules(e: unknown): boolean {
    return (
        isAxiosError(e) &&
        e.response?.status === 404 &&
        e.response.headers["x-powered-by"] === "Next.js" &&
        !OrbitErrorBody.safeParse(e.response.data).success
    );
}

/** How long Orbit has to answer a lookup about places and their rules. */
const PLACE_LOOKUP_TIMEOUT_MS = 10_000;

const OrbitErrorBody = z.object({ error: z.string() });

interface HttpClient {
    get(url: string, config: AxiosRequestConfig): Promise<{ data: unknown }>;
    post(url: string, body: unknown, config: AxiosRequestConfig): Promise<{ data: unknown }>;
    put(url: string, body: unknown, config: AxiosRequestConfig): Promise<{ data: unknown }>;
}

/**
 * Client of Orbit's /api/friends routes. Friendships and settings live in the admin; only usable when the
 * pusher has an admin (ADMIN_API_URL and ADMIN_API_TOKEN), otherwise every call fails with "friends_unavailable".
 */
export class FriendsService {
    constructor(
        private readonly baseUrl: string | undefined,
        private readonly token: string | undefined,
        private readonly http: HttpClient = axios
    ) {
        if (baseUrl && !token) {
            console.warn("Friends are off: ADMIN_API_URL is set but ADMIN_API_TOKEN is not");
        }
    }

    isEnabled(): boolean {
        return !!this.baseUrl && !!this.token;
    }

    getFriends(userUuid: string): Promise<OrbitFriendsList> {
        return this.call(async () => {
            const response = await this.http.get(this.url("/api/friends"), {
                headers: this.headers(),
                params: { userUuid },
            });
            return OrbitFriendsList.parse(response.data);
        });
    }

    /** Returns the relationship once the action is done. */
    act(
        userUuid: string,
        targetUuid: string,
        action: FriendAction,
        chosenAt?: number,
        from?: ChoiceFrom
    ): Promise<string> {
        return this.call(async () => {
            const response = await this.http.post(
                this.url("/api/friends/action"),
                { userUuid, targetUuid, action, chosenAt, ...from },
                { headers: this.headers() }
            );
            return OrbitFriendAction.parse(response.data).relationship;
        });
    }

    search(userUuid: string, q: string): Promise<OrbitFriendSearch> {
        return this.call(async () => {
            const response = await this.http.get(this.url("/api/friends/search"), {
                headers: this.headers(),
                params: { userUuid, q },
            });
            return OrbitFriendSearch.parse(response.data);
        });
    }

    getSettings(userUuid: string): Promise<OrbitFriendSettings> {
        return this.call(async () => {
            const response = await this.http.get(this.url("/api/friends/settings"), {
                headers: this.headers(),
                params: { userUuid },
            });
            return OrbitFriendSettingsAnswer.parse(response.data).settings;
        });
    }

    updateSettings(userUuid: string, settings: Partial<OrbitFriendSettings>): Promise<OrbitFriendSettings> {
        return this.call(async () => {
            const response = await this.http.put(
                this.url("/api/friends/settings"),
                { userUuid, settings },
                { headers: this.headers() }
            );
            return OrbitFriendSettingsAnswer.parse(response.data).settings;
        });
    }

    getRelationship(userUuid: string, targetUuid: string): Promise<OrbitFriendRelationship> {
        return this.call(async () => {
            const response = await this.http.get(this.url("/api/friends/relationship"), {
                headers: this.headers(),
                params: { userUuid, targetUuid },
            });
            return OrbitFriendRelationship.parse(response.data);
        });
    }

    /** Display names of rooms by play URI (at most FRIEND_PLACES_MAX_URIS); null for a room Orbit does not know. */
    getPlaces(playUris: string[]): Promise<Record<string, FriendPlace | null>> {
        return this.call(async () => {
            const response = await this.http.post(
                this.url("/api/friends/places"),
                { playUris },
                { headers: this.headers(), timeout: PLACE_LOOKUP_TIMEOUT_MS }
            );
            return OrbitFriendPlaces.parse(response.data).places;
        });
    }

    /** `userUuid` joined a bubble with `otherUuids` in the room `playUri`. */
    recordMet(userUuid: string, otherUuids: string[], playUri: string): Promise<void> {
        return this.call(async () => {
            await this.http.post(
                this.url("/api/friends/met"),
                { userUuid, otherUuids, playUri },
                { headers: this.headers() }
            );
        });
    }

    getMet(userUuid: string): Promise<OrbitFriendsMet> {
        return this.call(async () => {
            const response = await this.http.get(this.url("/api/friends/met"), {
                headers: this.headers(),
                params: { userUuid },
            });
            return OrbitFriendsMet.parse(response.data);
        });
    }

    /** The card behind a friend link; no `userUuid` for a guest. */
    openLink(code: string, userUuid: string | undefined): Promise<OrbitFriendLink> {
        return this.call(async () => {
            const response = await this.http.get(this.url("/api/friends/link"), {
                headers: this.headers(),
                params: userUuid ? { code, userUuid } : { code },
            });
            return OrbitFriendLink.parse(response.data);
        });
    }

    /** The chat ID of someone whose request is waiting for `userUuid`, to write to them first. */
    messageFirst(userUuid: string, targetUuid: string): Promise<string> {
        return this.call(async () => {
            const response = await this.http.post(
                this.url("/api/friends/message-first"),
                { userUuid, targetUuid },
                { headers: this.headers() }
            );
            return OrbitMessageFirst.parse(response.data).chatId;
        });
    }

    /** The house rules of a room; null when it has none. */
    getHouseRules(userUuid: string, playUri: string): Promise<OrbitHouseRules | null> {
        return this.call(async () => {
            try {
                const response = await this.http.get(this.url("/api/house-rules/here"), {
                    headers: this.headers(),
                    params: { userUuid, playUri },
                    timeout: PLACE_LOOKUP_TIMEOUT_MS,
                });
                return OrbitHouseRulesAnswer.parse(response.data).rules;
            } catch (e) {
                if (withoutHouseRules(e)) return null;
                throw e;
            }
        });
    }

    /** Whether the house rules let this caller invite someone who is in these rooms. */
    getRingReach(actorUuid: string, playUris: string[]): Promise<RingReach> {
        return this.call(async () => {
            const params = new URLSearchParams({ actorUuid });
            for (const playUri of playUris) params.append("playUri", playUri);
            try {
                const response = await this.http.get(this.url("/api/house-rules/rings"), {
                    headers: this.headers(),
                    params,
                    timeout: PLACE_LOOKUP_TIMEOUT_MS,
                });
                return OrbitRingReach.parse(response.data).rings;
            } catch (e) {
                if (withoutHouseRules(e)) return "ok" as const;
                throw e;
            }
        });
    }

    private url(path: string): string {
        return `${this.baseUrl}${path}`;
    }

    private headers(): Record<string, string> {
        return { Authorization: `${this.token}` };
    }

    private async call<T>(request: () => Promise<T>): Promise<T> {
        if (!this.isEnabled()) {
            throw new FriendsError("friends_unavailable");
        }
        try {
            return await request();
        } catch (e) {
            if (isAxiosError(e) && e.response && e.response.status >= 400 && e.response.status < 500) {
                const body = OrbitErrorBody.safeParse(e.response.data);
                if (body.success) {
                    throw new FriendsError(body.data.error, e.response.status);
                }
            }
            throw e;
        }
    }
}

export const friendsService = new FriendsService(ADMIN_API_URL, ADMIN_API_TOKEN);

/** At most `limit` calls per socket in any `windowMs`. */
export class PerSocketRateLimiter<S extends object> {
    private readonly calls = new WeakMap<S, number[]>();

    constructor(
        private readonly limit: number,
        private readonly windowMs: number,
        private readonly now: () => number = Date.now
    ) {}

    /** Counts a call; false when the socket is over its limit (the call is then not counted). */
    take(socket: S): boolean {
        const now = this.now();
        const recent = (this.calls.get(socket) ?? []).filter((at) => at > now - this.windowMs);
        if (recent.length >= this.limit) {
            this.calls.set(socket, recent);
            return false;
        }
        recent.push(now);
        this.calls.set(socket, recent);
        return true;
    }
}
