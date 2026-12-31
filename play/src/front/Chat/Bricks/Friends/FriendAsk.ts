import { botIdFromChatId } from "../../Bots/BotChatStatus";

/** The most characters a question may carry, as Orbit counts them. */
export const QUESTION_MAX = 300;

const FLAG_OR_UNSAFE =
    /(\u{1f3f4}[\u{e0030}-\u{e0039}\u{e0061}-\u{e007a}]{2,6}\u{e007f})|[\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;

/**
 * A typed question as Orbit accepts it: one line, no invisible marks, no space at either end. Orbit refuses text that
 * differs from this rather than change what was approved, so it is folded before the person reviews it.
 */
export function tidyQuestion(value: string): string {
    return value
        .replace(/\s+/g, " ")
        .replace(FLAG_OR_UNSAFE, (_mark, flag: string | undefined) => flag ?? "")
        .replace(/\s+/g, " ")
        .trim();
}

export type Person = {
    uuid: string;
    name: string | null;
    chatId: string | null;
    characterTextures: { id: string; url: string }[];
};
export type Brick = { id: string; name: string; characterTextureId: string | null };
export type Friend = Person & { brick: Brick | null };
export type Share = "ask" | "free" | "never";
export interface Connection {
    id: string;
    status: "incoming" | "outgoing" | "connected" | "ended" | "no-answer";
    friendUuid: string;
    friendName: string | null;
    brickId: string | null;
    brickName: string | null;
    friendBrick: Brick | null;
    question: string;
    createdAt: string;
    acceptedAt: string | null;
    share: Share;
    calendar: boolean;
    ownKey: boolean;
}
export interface Directory {
    self: Person;
    bricks: (Brick & { isDefault: boolean })[];
    friends: Friend[];
    connections: Connection[];
}
export type Offer = { id: string; friendUuid: string; brickId: string; question: string; createdAt: string };
export type Preview = {
    words: string | null;
    digest: string;
    topic: "availability" | "private" | "general";
    privateCategory?: "address" | "money" | "health" | "other";
    canRemember: boolean;
};
export interface Ask {
    id: string;
    connectionId: string;
    question: string;
    createdAt: string;
    role: "asker" | "helper";
    status: "waiting" | "answered" | "no-answer";
    answer?: string;
    sentAt?: string;
    automatic?: boolean;
    preview?: Preview;
}
export interface Inbox {
    offers: Offer[];
    asks: Ask[];
}
export type Overview = Directory & Inbox;
export type Pointer = { id: string; kind: "offer" | "request" | "draft" | "waiting" | "result" };
export type Dialog =
    | { screen: "new"; friendUuid?: string }
    | { screen: "connection" | "end" | "record"; id: string }
    | { screen: "card"; note: Pointer };

export type Command =
    | { action: "request"; friendUuid: string; brickId: string; question: string; requestKey: string }
    | { action: "accept"; id: string; brickId: string }
    | { action: "refuse" | "end" | "block" | "withdraw"; id: string }
    | { action: "share"; id: string; share: Share }
    | { action: "ask"; connectionId: string; question: string; requestKey: string }
    | { action: "stop" | "decline" | "dismiss"; id: string }
    | { action: "edit"; id: string; digest: string; words: string }
    | { action: "send"; id: string; digest: string; words: string; remember: boolean };

/** A notice is a pointer. Names, words, permissions and decisions come from the signed-in person's own Orbit. */
export function readPointer(
    sender: string | undefined,
    content: Record<string, unknown> | undefined
): Pointer | undefined {
    if (
        !botIdFromChatId(sender) ||
        (content?.msgtype !== "m.notice" && content?.msgtype !== "m.text") ||
        content["m.relates_to"]
    )
        return;
    const field = content["universe.friend_ask"];
    if (!field || typeof field !== "object") return;
    const { id, kind } = field as Record<string, unknown>;
    if (typeof id !== "string" || !id) return;
    if (kind === "offer" || kind === "request" || kind === "draft" || kind === "waiting" || kind === "result")
        return { id, kind };
    return;
}

export function overview(directory: unknown, inbox: unknown): Overview | undefined {
    const people = directory as Directory | undefined;
    const cards = inbox as Inbox | undefined;
    if (
        !people?.self?.uuid ||
        !Array.isArray(people.bricks) ||
        !Array.isArray(people.friends) ||
        !Array.isArray(people.connections) ||
        !cards ||
        !Array.isArray(cards.offers) ||
        !Array.isArray(cards.asks)
    )
        return;
    return { ...people, asks: cards.asks, offers: cards.offers };
}

export function resolve(data: Overview, note: Pointer, source?: string) {
    if (note.kind === "offer") {
        const offer = data.offers.find((o) => o.id === note.id);
        if (!offer || (source && source !== offer.brickId)) return;
        const friend = data.friends.find((f) => f.uuid === offer.friendUuid);
        const connection = data.connections.find(
            (c) => c.friendUuid === offer.friendUuid && c.status !== "ended" && c.status !== "no-answer"
        );
        if (!friend || (connection && connection.status !== "connected")) return;
        return { offer, friend, connection };
    }
    const ask = note.kind === "request" ? undefined : data.asks.find((a) => a.id === note.id);
    const connection = data.connections.find((c) => c.id === (note.kind === "request" ? note.id : ask?.connectionId));
    if (!connection) return;
    const friend = data.friends.find((f) => f.uuid === connection.friendUuid);
    if (!friend) return;
    if (note.kind === "request") {
        // The recipient may select a different Brick when accepting. The original notice stays with the default.
        if (
            (connection.status !== "incoming" && connection.status !== "no-answer") ||
            (source && source !== connection.brickId)
        )
            return;
        return { connection, friend };
    }
    if (!ask || (source && source !== connection.brickId)) return;
    if (note.kind === "draft") {
        if (ask.role !== "helper" || !ask.preview || ask.status !== "waiting" || connection.status !== "connected")
            return;
    } else if (ask.role !== "asker" || (note.kind === "result" && ask.status === "waiting")) return;
    return { connection, friend, ask };
}

/** No helper strategy, decline timestamp or close reason participates in the asker's presentation. */
export function canRemember(ask: Ask, connection: Connection): boolean {
    return (
        ask.role === "helper" &&
        ask.status === "waiting" &&
        connection.status === "connected" &&
        connection.calendar === true &&
        ask.preview?.topic === "availability" &&
        ask.preview.canRemember === true &&
        !!ask.preview.words
    );
}

/** Always submit exactly the revision on screen. Edits are a separate command, never an implicit Send. */
export function sendShown(ask: Ask, connection: Connection, remember: boolean): Command | undefined {
    const shown = ask.preview;
    if (
        ask.role !== "helper" ||
        ask.status !== "waiting" ||
        connection.status !== "connected" ||
        !shown?.words ||
        !shown.digest ||
        shown.topic === "private" ||
        (remember && !canRemember(ask, connection))
    )
        return;
    return { action: "send", id: ask.id, words: shown.words, digest: shown.digest, remember };
}

export function needsDecision(data: Overview): Pointer[] {
    const entries: Pointer[] = [
        ...data.connections.filter((c) => c.status === "incoming").map((c) => ({ kind: "request" as const, id: c.id })),
        ...data.asks
            .filter((a) => a.role === "helper" && a.preview && a.status === "waiting")
            .map((a) => ({ kind: "draft" as const, id: a.id })),
        ...data.offers.map((o) => ({ kind: "offer" as const, id: o.id })),
    ];
    return entries.filter((n) => !!resolve(data, n));
}
