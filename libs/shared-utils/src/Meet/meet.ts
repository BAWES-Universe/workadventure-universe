/**
 * "Meet now": a private call someone joins from a link, with no account, no map and no avatar.
 *
 * The call is a media-server (LiveKit) room that belongs to no map room. The pusher holds who may be in it: the host
 * (a signed-in person) and the guests the host let in one by one. A guest never gets a game connection: all they ever
 * talk to is the few HTTP routes below and, once let in, that one media room.
 *
 * What the browser and the server both need to agree on lives here.
 */

/** Where the guest's page is served. The link is this path plus the call's secret code. */
export const MEET_PAGE_PREFIX = "/meet/";

/** Where the call's HTTP routes are on the pusher. */
export const MEET_API_PREFIX = "meet-api/";

/** The only reactions a call passes on. Anything else received on the media room's data channel is ignored. */
export const MEET_REACTIONS = ["👍", "❤️", "😂", "👏", "🎉", "😮"] as const;
export type MeetReaction = (typeof MEET_REACTIONS)[number];

export function isMeetReaction(value: unknown): value is MeetReaction {
    return typeof value === "string" && (MEET_REACTIONS as readonly string[]).includes(value);
}

/**
 * The name a guest typed, made safe to show: no control characters, no characters that reorder the text around them
 * (the name is shown inside "Says they are …"), single spaces, and no longer than a player's name may be.
 * Returns an empty string when nothing is left.
 */
export function cleanGuestName(value: string, maxLength: number): string {
    const cleaned = value
        .replace(/[\p{Cc}\u061C\u200B\u200E\u200F\u2028\u2029\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu, " ")
        .replace(/\s+/gu, " ")
        .trim();
    return Array.from(cleaned).slice(0, maxLength).join("").trim();
}

/** What a participant of the media room is, as the server wrote it in their pass (they cannot change it). */
export type MeetParticipantInfo = { role: "host" } | { role: "guest"; guestId: string };

export function parseMeetParticipantInfo(metadata: string | undefined): MeetParticipantInfo | undefined {
    if (!metadata) return undefined;
    try {
        const value = JSON.parse(metadata) as { role?: unknown; guestId?: unknown };
        if (value.role === "host") return { role: "host" };
        if (value.role === "guest" && typeof value.guestId === "string") {
            return { role: "guest", guestId: value.guestId };
        }
    } catch {
        return undefined;
    }
    return undefined;
}

/** The pass into the media room. `epoch` changes when the call moves to a new room (after someone is removed). */
export interface MeetPass {
    url: string;
    token: string;
    epoch: number;
}

export type MeetLinkView = { status: "live"; hostName: string } | { status: "ended"; hostName?: string };

export type MeetGuestView =
    | {
          status: "waiting";
          hostName: string;
          /** They were in this call before and left or dropped: the host lets them in again. */
          returning: boolean;
      }
    | { status: "in"; hostName: string; pass?: MeetPass }
    | { status: "declined"; hostName: string; canAskAgain: boolean }
    | { status: "left"; hostName: string }
    | { status: "full"; hostName: string }
    | { status: "ended"; hostName?: string };

export type MeetKnockAnswer = { secret?: string; view: MeetGuestView };

export interface MeetPerson {
    id: string;
    name: string;
}

export type MeetHostView =
    | {
          status: "live";
          hostName: string;
          /** When the link stops working, in ms since 1970. */
          expiresAt: number;
          waiting: MeetPerson[];
          people: MeetPerson[];
          pass?: MeetPass;
      }
    | { status: "ended" };
