import { drawRoom } from "./drawRoom";
import type { PictureFraming } from "./PictureFraming";

/**
 * The rooms' pictures, kept on this device: drawn once (drawRoom.ts), shown at once from then on, and drawn again now
 * and then, since rooms change. Two are drawn at a time, so a long list never gets in the way of the room on screen.
 */

const CACHE_NAME = "room-pictures-v4";
const OLD_CACHE_NAMES = ["room-pictures-v1", "room-pictures-v2", "room-pictures-v3"];
const FRAMING = "x-framing";
const DRAWN_AT = "x-drawn-at";
const FRESH_MS = 60 * 60 * 1000;
const DRAWN_AT_ONCE = 2;

export interface RoomPictureView {
    url: string;
    framing: PictureFraming;
}

interface KeptPicture extends RoomPictureView {
    drawnAt: number;
}

const kept = new Map<string, KeptPicture>();
const drawing = new Map<string, Promise<KeptPicture | undefined>>();
const waiting: (() => void)[] = [];
let busy = 0;

function keyOf(roomUrl: string): string {
    const url = new URL(roomUrl, window.location.href);
    return `${url.origin}${url.pathname}`;
}

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (busy >= DRAWN_AT_ONCE) {
        await new Promise<void>((resolve) => {
            waiting.push(resolve);
        });
    }
    busy++;
    try {
        return await work();
    } finally {
        busy--;
        waiting.shift()?.();
    }
}

/** A browser that keeps nothing (private windows) still shows the pictures: they are drawn again each time. */
async function openCache(): Promise<Cache | undefined> {
    try {
        return "caches" in window ? await caches.open(CACHE_NAME) : undefined;
    } catch {
        return undefined;
    }
}

function cacheKey(key: string): string {
    return `/room-pictures/${encodeURIComponent(key)}`;
}

function remember(key: string, blob: Blob, framing: PictureFraming, drawnAt: number): KeptPicture {
    const last = kept.get(key);
    // Whoever still shows the old one gets the new one in a moment.
    if (last) setTimeout(() => URL.revokeObjectURL(last.url), 10_000);
    const picture = { url: URL.createObjectURL(blob), framing, drawnAt };
    kept.set(key, picture);
    return picture;
}

async function readKept(key: string): Promise<KeptPicture | undefined> {
    const inMemory = kept.get(key);
    if (inMemory) return inMemory;
    try {
        const response = await (await openCache())?.match(cacheKey(key));
        const framing = response?.headers.get(FRAMING);
        if (!response || !framing) return undefined;
        const blob = await response.blob();
        return (
            kept.get(key) ??
            remember(key, blob, JSON.parse(framing) as PictureFraming, Number(response.headers.get(DRAWN_AT)) || 0)
        );
    } catch {
        return undefined;
    }
}

function draw(key: string): Promise<KeptPicture | undefined> {
    const already = drawing.get(key);
    if (already) return already;
    const drawn = inTurn(async () => {
        try {
            const { blob, framing } = await drawRoom(key);
            const picture = remember(key, blob, framing, Date.now());
            const headers = {
                "content-type": blob.type,
                [DRAWN_AT]: String(picture.drawnAt),
                [FRAMING]: JSON.stringify(framing),
            };
            await (await openCache())?.put(cacheKey(key), new Response(blob, { headers })).catch(() => undefined);
            return picture;
        } catch (error) {
            // A room this person cannot open, or whose map cannot be read, keeps its letter.
            console.info("Could not draw the picture of a room", key, error);
            return undefined;
        }
    }).finally(() => drawing.delete(key));
    drawing.set(key, drawn);
    return drawn;
}

/** The picture this device has of a room, whatever its age, without drawing one. */
export async function keptRoomPicture(roomUrl: string): Promise<RoomPictureView | undefined> {
    return readKept(keyOf(roomUrl));
}

/** Rooms that turned this person away: no picture is drawn of them. One kept from when they could go in stays. */
const closed = new Set<string>();

export function roomIsClosed(roomUrl: string): void {
    closed.add(keyOf(roomUrl));
}

/** Calls "show" with the room's picture: the kept one at once, then a newer one if the kept one is old. */
export async function showRoomPicture(roomUrl: string, show: (picture: RoomPictureView) => void): Promise<void> {
    const key = keyOf(roomUrl);
    const picture = await readKept(key);
    if (picture) show(picture);
    if (closed.has(key) || (picture && Date.now() - picture.drawnAt < FRESH_MS)) return;
    const newer = await draw(key);
    if (newer) show(newer);
}

/** The room was changed (the room editor closed): its picture is drawn again the next time it is shown. */
export function roomPictureChanged(roomUrl: string): void {
    const key = keyOf(roomUrl);
    const picture = kept.get(key);
    if (picture) picture.drawnAt = 0;
    openCache()
        .then((cache) => cache?.delete(cacheKey(key)))
        .catch(() => undefined);
}

/** Signing out: the pictures are of rooms this person could open. */
export async function forgetRoomPictures(): Promise<void> {
    for (const { url } of kept.values()) URL.revokeObjectURL(url);
    kept.clear();
    try {
        if ("caches" in window) await Promise.all([CACHE_NAME, ...OLD_CACHE_NAMES].map((name) => caches.delete(name)));
    } catch (error) {
        console.error("Could not delete the rooms' pictures", error);
    }
}
