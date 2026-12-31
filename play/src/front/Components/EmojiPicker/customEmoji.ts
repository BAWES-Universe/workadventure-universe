// The emojis of the universe of the room the person is in: asked of our own server, which asks Orbit. Everything that
// draws a custom emoji takes its picture from this list, never from what a message says.
import { derived, get, writable } from "svelte/store";
import { customEmojiName } from "../../../common/CustomEmoji";
import type { EmojiOrigin } from "../../../common/CustomEmoji";
import type { Emoji } from "./emojiData";

export interface CustomEmoji {
    id: string;
    name: string;
    url: string;
    animated: boolean;
    addedByName: string | null;
    canRemove: boolean;
}

export interface UniverseEmojis {
    universeId: string;
    universeName: string;
    emojis: CustomEmoji[];
    canAdd: boolean;
    limits?: { maxStill: number; maxAnimated: number };
    /** The universes this person is a member of. */
    memberOf?: { id: string; name: string }[];
}

/** Why an emoji could not be added, as the server says it: name_taken, bad_name, full, too_big, not_a_picture... */
export class CustomEmojiError extends Error {
    constructor(public readonly code: string) {
        super(code);
        this.name = "CustomEmojiError";
    }
}

/** A list this old is asked for again when the panel opens. */
const STALE_MS = 10_000;
/** A name that is not in the list may have just been added: ask again, but not more often than this. */
const MISS_ASKS_AGAIN_MS = 30_000;

export const universeEmojis = writable<UniverseEmojis | undefined>(undefined);

/** Each one by its name. */
export const universeEmojisByName = derived(
    universeEmojis,
    (universe) => new Map((universe?.emojis ?? []).map((emoji) => [emoji.name, emoji]))
);

/** Our own server, and who is asking it. Given on entering a room, so that drawing an emoji needs neither. */
export interface EmojiServer {
    /** Ends with "/". */
    address: string;
    token: () => string | null;
}

let server: EmojiServer | undefined;
let roomUrl: string | undefined;
let askedAt = 0;
let asking: Promise<void> | undefined;

function request(path: string, init: RequestInit = {}): Promise<Response> {
    if (!server) return Promise.reject(new Error("No room entered yet"));
    return fetch(`${server.address}emojis/${path}`, {
        ...init,
        headers: { Authorization: server.token() ?? "", ...init.headers },
    });
}

async function ask(room: string): Promise<void> {
    const response = await request("list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomUrl: room }),
    });
    if (!response.ok) throw new Error(`Universe emojis: ${response.status}`);
    const answer = (await response.json()) as UniverseEmojis;
    // Gone to another room since
    if (room === roomUrl && Array.isArray(answer?.emojis)) universeEmojis.set(answer);
}

/** Asks for the list again. A failure keeps what was there. */
export function refreshUniverseEmojis(): Promise<void> {
    const room = roomUrl;
    if (!room) return Promise.resolve();
    if (asking) return asking;
    askedAt = Date.now();
    const answered = ask(room)
        .catch((error) => console.warn(error))
        .finally(() => {
            if (asking === answered) asking = undefined;
        });
    asking = answered;
    return answered;
}

/** Called on joining a room: its universe's emojis are fetched, and another universe's are dropped. */
export function enterRoomForEmojis(url: string, from: EmojiServer): void {
    server = from;
    if (url !== roomUrl) {
        roomUrl = url;
        asking = undefined;
        universeEmojis.set(undefined);
    }
    refreshUniverseEmojis().catch((error) => console.warn(error));
}

export function refreshStaleUniverseEmojis(): void {
    if (Date.now() - askedAt > STALE_MS) refreshUniverseEmojis().catch((error) => console.warn(error));
}

/** For what must not act on an old list: settles once the list is current, or undefined when it already is. */
export function awaitedUniverseEmojis(): Promise<void> | undefined {
    if (asking) return asking;
    return roomUrl && Date.now() - askedAt > STALE_MS ? refreshUniverseEmojis() : undefined;
}

/** The emoji ":name:" stands for here, or undefined. */
export function customEmojiFor(value: string): CustomEmoji | undefined {
    const name = customEmojiName(value);
    if (!name) return undefined;
    const found = get(universeEmojisByName).get(name);
    if (!found && Date.now() - askedAt > MISS_ASKS_AGAIN_MS) {
        refreshUniverseEmojis().catch((error) => console.warn(error));
    }
    return found;
}

/** Whether what was sent is an emoji this universe has now. */
export function emojiIsFromHere(origin: EmojiOrigin | undefined, universe: UniverseEmojis | undefined): boolean {
    if (!origin?.universeId || origin.universeId !== universe?.universeId) return false;
    return universe.emojis.some((emoji) => emoji.id === origin.id);
}

/** Whether a kept favourite is still the emoji that was chosen: a standard one, or this universe's very own. */
export function favouriteIsHere(
    favourite: { emoji: string; origin?: EmojiOrigin },
    universe?: UniverseEmojis
): boolean {
    return customEmojiName(favourite.emoji) === undefined || emojiIsFromHere(favourite.origin, universe);
}

/** A custom emoji as the panel lists it: typed and sent as ":name:", drawn from its picture. */
export function asPanelEmoji(emoji: CustomEmoji): Emoji & { url: string } {
    return { char: `:${emoji.name}:`, group: -1, label: emoji.name, names: [emoji.name], words: "", url: emoji.url };
}

export async function addUniverseEmoji(name: string, picture: Blob): Promise<void> {
    const query = new URLSearchParams({ roomUrl: roomUrl ?? "", name });
    let response: Response;
    try {
        response = await request(`add?${query.toString()}`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: picture,
        });
    } catch {
        throw new CustomEmojiError("unavailable");
    }
    if (!response.ok) {
        const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
        // The server refuses a body over its limit before it reads a code out of it
        const code = response.status === 413 ? "too_big" : typeof body?.error === "string" ? body.error : "unavailable";
        // What the list says is what there is room for now, and whose it is
        if (code === "full") {
            asking = undefined;
            await refreshUniverseEmojis().catch((error) => console.warn(error));
        }
        throw new CustomEmojiError(code);
    }
    // One asked for before the add may still be on its way: ask anew
    asking = undefined;
    await refreshUniverseEmojis();
}

/** Which kinds have no room left: undefined while both have some. */
export function fullKinds(universe: UniverseEmojis | undefined): "all" | "still" | "moving" | undefined {
    if (!universe?.limits) return undefined;
    const moving = universe.emojis.filter((emoji) => emoji.animated).length;
    const fullStill = universe.emojis.length - moving >= universe.limits.maxStill;
    const fullMoving = moving >= universe.limits.maxAnimated;
    if (fullStill && fullMoving) return "all";
    if (fullStill) return "still";
    return fullMoving ? "moving" : undefined;
}

/** Whether the person may remove any emoji of the full kind, only some they added, or none. */
export function whoCanMakeRoom(universe: UniverseEmojis | undefined, full: "all" | "still" | "moving") {
    const held = (universe?.emojis ?? []).filter((emoji) => full === "all" || emoji.animated === (full === "moving"));
    const removable = held.filter((emoji) => emoji.canRemove).length;
    if (removable === 0) return "none";
    return removable === held.length ? "any" : "own";
}

/** One emoji's picture, through our own server, to be copied into a private chat. */
export async function universeEmojiPicture(id: string): Promise<Blob> {
    const query = new URLSearchParams({ roomUrl: roomUrl ?? "" });
    const response = await request(`${encodeURIComponent(id)}/file?${query.toString()}`);
    if (!response.ok) throw new Error(`Emoji picture: ${response.status}`);
    return response.blob();
}
