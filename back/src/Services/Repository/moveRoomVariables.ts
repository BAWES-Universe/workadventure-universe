import type { Renaming } from "@workadventure/messages";
import type { RedisClient } from "../RedisClient";

/** Between a player's saved values and the room or room group they belong to (see PlayerVariables). */
const OF = "_|@|_";

/** Saved values are filed under a room's URL or a room group's name. A renamed one takes them along. */
export async function moveRoomVariables(redis: RedisClient, rooms: Renaming[], groups: Renaming[]): Promise<void> {
    const pathOf = (path: string) => new URL(path, "http://room.invalid").pathname;
    // Rooms are matched by their path, so the values follow on whichever host name they were saved under.
    const paths = new Map(rooms.map(({ from, to }) => [pathOf(from), pathOf(to)]));
    const names = new Map(groups.map(({ from, to }) => [from, to]));

    const renamedUrl = (url: string) => {
        if (!/^https?:\/\//.test(url)) return undefined;
        const address = new URL(url);
        const path = paths.get(address.pathname);
        if (path === undefined) return undefined;
        address.pathname = path;
        return address.toString();
    };
    const renamedKey = (key: string) => {
        const at = key.indexOf(OF);
        // A room's own values are filed under its URL alone.
        if (at === -1) return renamedUrl(key);
        const owner = key.slice(0, at + OF.length);
        const place = key.slice(at + OF.length);
        const renamed = owner.startsWith("pr_")
            ? renamedUrl(place)
            : owner.startsWith("pw_")
            ? names.get(place)
            : undefined;
        return renamed === undefined ? undefined : owner + renamed;
    };

    // Listed first and moved after, so that the walk over the keys does not meet what it has just renamed.
    const moves = new Map<string, string>();
    for await (const key of redis.scanIterator({ COUNT: 1000 })) {
        const renamed = renamedKey(key);
        if (renamed !== undefined && renamed !== key) moves.set(key, renamed);
    }
    for (const [from, to] of moves) {
        // eslint-disable-next-line no-await-in-loop -- one key at a time keeps the store responsive
        await moveKey(redis, from, to);
    }
}

async function moveKey(redis: RedisClient, from: string, to: string): Promise<void> {
    if (await redis.renameNX(from, to)) return;
    // Something was saved under the new name already. Those values are newer and stay.
    for (const [field, value] of Object.entries(await redis.hGetAll(from))) {
        // eslint-disable-next-line no-await-in-loop
        await redis.hSetNX(to, field, value);
    }
    // The longer of the two lifetimes wins, so no value goes earlier than it would have.
    const [left, there] = await Promise.all([redis.ttl(from), redis.ttl(to)]);
    if (left === -1) await redis.persist(to);
    else if (there !== -1 && left > there) await redis.expire(to, left);
    await redis.del(from);
}
