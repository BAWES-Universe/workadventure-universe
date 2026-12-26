import { botIdFromChatId } from "../Bots/BotChatStatus";

/**
 * "Who is Lina?" and "Ask to meet" (Brick network): the profiles a Brick's answer carries, and what a tap sends back.
 * The bot server answers with only what each person shows the one asking. Nothing here talks to a server or reads a
 * store, so every rule can be unit tested.
 */

/** On a Brick's answer: the profiles of the people it was asked about. */
export const PEOPLE_KEY = "universe.people";
/** On the person's message: "Ask to meet" under a profile, or new words saved on the send card. */
export const MEET_KEY = "universe.meet";
/** The longest note sent with a friend request, in characters. */
export const HELLO_MAX = 300;

export interface PersonProfile {
    uuid: string;
    name: string;
    /** Their Woka layers, bottom first. */
    look: { id: string; url: string }[];
    sharedWorld: string | null;
    bio: string | null;
    links: { label: string; url: string }[];
    places: string[];
    relationship: "none" | "friends" | "request_sent" | "request_received";
    canAsk: boolean;
}

export interface MeetTap {
    uuid: string;
    name: string;
    hello?: string;
}

/** What a tap puts on the person's message. */
export function meetContent(tap: MeetTap): Record<string, unknown> {
    return { [MEET_KEY]: { v: 1, ...tap } };
}

const PEOPLE_MAX = 5;
const RELATIONSHIPS = ["none", "friends", "request_sent", "request_received"] as const;

const text = (value: unknown, max: number): string | null =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

const records = (value: unknown, max: number): Record<string, unknown>[] =>
    (Array.isArray(value) ? value.slice(0, max) : []).filter(
        (one): one is Record<string, unknown> => !!one && typeof one === "object"
    );

/** The profiles a bot's message carries; none for anyone else's message or anything malformed. */
export function readPeople(sender: string | null | undefined, content: Record<string, unknown>): PersonProfile[] {
    if (botIdFromChatId(sender) === undefined || content.msgtype !== "m.text") return [];
    const field = content[PEOPLE_KEY] as { v?: unknown; people?: unknown } | undefined;
    if (!field || typeof field !== "object" || field.v !== 1) return [];
    const people: PersonProfile[] = [];
    for (const row of records(field.people, PEOPLE_MAX)) {
        const uuid = text(row.uuid, 100);
        const name = text(row.name, 100);
        const relationship = RELATIONSHIPS.find((one) => one === row.relationship);
        if (!uuid || !name || !relationship || people.some((other) => other.uuid === uuid)) continue;
        people.push({
            uuid,
            name,
            look: records(row.look, 12).flatMap((layer) =>
                typeof layer.id === "string" && typeof layer.url === "string" ? [{ id: layer.id, url: layer.url }] : []
            ),
            sharedWorld: text(row.sharedWorld, 100),
            bio: text(row.bio, 500),
            links: records(row.links, 5).flatMap((link) => {
                const label = text(link.label, 80);
                const url = text(link.url, 2000);
                return label && url && /^https?:\/\//i.test(url) ? [{ label, url }] : [];
            }),
            places: (Array.isArray(row.places) ? row.places.slice(0, 3) : []).flatMap(
                (place) => text(place, 100) ?? []
            ),
            relationship,
            canAsk: row.canAsk === true,
        });
    }
    return people;
}
