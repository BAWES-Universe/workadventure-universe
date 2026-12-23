import { GUEST_BRICK_ID } from "../Bricks/GuestBrick";
import type { Contact } from "./link";

/** The Brick for guests, as a chat link names it. */
export const GUEST_BRICK_CONTACT: Contact = { kind: "brick", id: GUEST_BRICK_ID };

export function isGuestBrickContact(contact: Contact): boolean {
    return contact.kind === "brick" && contact.id === GUEST_BRICK_ID;
}

export interface GuestArrival {
    url: URL;
    room: { isChatEnabled: boolean; authenticationMandatory: boolean; expireOn?: Date };
    /** Orbit's address: the Brick for guests lives there, so without it there is none. */
    orbitUrl: string | undefined;
    signedIn: boolean;
    named: boolean;
    hasAvatar: boolean;
    /** Shown inside another website's page. */
    embedded: boolean;
}

/**
 * Whether a guest who has just arrived talks to a Brick before anything is asked of them. It is for someone who would
 * otherwise be asked for a name or an avatar first. Everyone else starts as before: a member, a guest who has both,
 * a room that guests can't enter or that has no chat, a room inside another site's page, and a link that carries an
 * invitation or a visit, or walks to a spot or a person. A plain room address, which is what "Copy link" gives unless
 * "arrive next to me" is chosen, is none of those.
 */
export function talksToBrickFirst(arrival: GuestArrival, now: Date = new Date()): boolean {
    const { url, room } = arrival;
    if (!arrival.orbitUrl || arrival.signedIn || arrival.embedded) return false;
    if (arrival.named && arrival.hasAvatar) return false;
    if (room.authenticationMandatory || !room.isChatEnabled) return false;
    if (room.expireOn && now > room.expireOn) return false;
    if (url.pathname !== "/" && !/^\/[~_@*]\//.test(url.pathname)) return false;
    if (["invite", "inviteId", "visit"].some((name) => url.searchParams.has(name))) return false;
    // A start point on the map ("#start") is kept for when they enter. Walking to a spot or to a person ("#moveTo=",
    // "#moveToUser=…&moveToAvatar=…") is someone showing them there.
    return !/(^#|&)(moveTo|moveToUser|moveToAvatar)=/.test(url.hash);
}

/** The room's own small picture, when its map has one. Undefined otherwise: the row then shows a map sign. */
export async function roomPicture(wamUrl: string | undefined): Promise<string | undefined> {
    if (!wamUrl) return undefined;
    try {
        const response = await fetch(wamUrl);
        if (!response.ok) return undefined;
        const wam = (await response.json()) as { metadata?: { thumbnail?: unknown } } | null;
        const picture = wam?.metadata?.thumbnail;
        if (typeof picture !== "string" || !picture) return undefined;
        const address = new URL(picture, wamUrl);
        return address.protocol === "https:" || address.protocol === "http:" ? address.href : undefined;
    } catch {
        return undefined;
    }
}
