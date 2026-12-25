import { writable } from "svelte/store";

/**
 * "Walk through it first": Orbit opens a listed map for one person at /@/universe/world/_try-<map>-<person>, or
 * _check-… from the admin list of maps. There is no room behind the address; this only says so on screen and leads back.
 */

/** How many camera areas are showing the bar themselves. */
export const walkBarInLayoutStore = writable(0);

const WALK = /^\/(?:@|_)\/(?:[^/]+\/){2}_(try|check)-([A-Za-z0-9-]{1,64})-[0-9a-f]{16}\/?$/;

export interface WalkThrough {
    mapId: string;
    /** The Orbit page "Back to maps" goes to. */
    back: string;
    /** The Orbit page "Use this map" goes to; none when an admin is only looking. */
    use?: string;
}

export function walkThroughOf(roomUrl: string): WalkThrough | null {
    let path: string;
    try {
        path = new URL(roomUrl).pathname;
    } catch {
        return null;
    }
    const match = WALK.exec(path);
    if (!match) return null;
    const [, from, mapId] = match;
    if (from === "check") return { mapId, back: "/admin/templates/maps" };
    return {
        mapId,
        back: "/admin/rooms/new?walked=1&pick=1",
        use: `/admin/rooms/new?walked=1&templateMapId=${encodeURIComponent(mapId)}`,
    };
}
