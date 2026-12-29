import { describe, expect, it } from "vitest";
import type { RedisClient } from "../src/Services/RedisClient";
import { moveRoomVariables } from "../src/Services/Repository/moveRoomVariables";

/** The few Redis commands the move uses, over a map of hashes. */
function store(initial: Record<string, Record<string, string>>, ttls: Record<string, number> = {}) {
    const keys = new Map(Object.entries(initial));
    const lifetimes = new Map(Object.entries(ttls));
    const redis = {
        async *scanIterator() {
            await Promise.resolve();
            yield* [...keys.keys()];
        },
        renameNX(from: string, to: string) {
            if (keys.has(to)) return Promise.resolve(false);
            keys.set(to, keys.get(from)!);
            keys.delete(from);
            return Promise.resolve(true);
        },
        hGetAll: (key: string) => Promise.resolve(keys.get(key) ?? {}),
        hSetNX(key: string, field: string, value: string) {
            const hash = keys.get(key)!;
            if (!(field in hash)) hash[field] = value;
            return Promise.resolve();
        },
        ttl: (key: string) => Promise.resolve(lifetimes.get(key) ?? -1),
        persist(key: string) {
            lifetimes.delete(key);
            return Promise.resolve();
        },
        expire(key: string, seconds: number) {
            lifetimes.set(key, seconds);
            return Promise.resolve();
        },
        del(key: string) {
            keys.delete(key);
            return Promise.resolve();
        },
    } as unknown as RedisClient;
    return { redis, keys, lifetimes };
}

const room = "https://play.example.test/@/u/w/r";
const renamed = "https://play.example.test/@/u/w/studio";

describe("moving saved values with a renamed room", () => {
    it("moves the room's values and each player's, and nothing else", async () => {
        const { redis, keys } = store({
            [room]: { door: "open" },
            [`pr_ann_|@|_${room}`]: { score: "::1" },
            [`${room}-too`]: { door: "shut" },
            [`pr_ann_|@|_${room}-too`]: { score: "::2" },
            [`pw_ann_|@|_u/w`]: { coins: "::3" },
            "something:else": { a: "b" },
        });
        await moveRoomVariables(redis, [{ from: "/@/u/w/r", to: "/@/u/w/studio" }], []);
        expect([...keys.keys()].sort()).toEqual(
            [
                renamed,
                `pr_ann_|@|_${renamed}`,
                `${room}-too`,
                `pr_ann_|@|_${room}-too`,
                `pw_ann_|@|_u/w`,
                "something:else",
            ].sort()
        );
        expect(keys.get(renamed)).toEqual({ door: "open" });
    });

    it("moves a renamed group's values, and matches a path written with other characters", async () => {
        const spaced = "https://other.example.test/@/u/w/my%20room";
        const { redis, keys } = store({ [spaced]: { a: "1" }, [`pw_ann_|@|_u/w`]: { coins: "::3" } });
        await moveRoomVariables(
            redis,
            [{ from: "/@/u/w/my room", to: "/@/u/w2/my room" }],
            [{ from: "u/w", to: "u/w2" }]
        );
        expect([...keys.keys()].sort()).toEqual(
            ["https://other.example.test/@/u/w2/my%20room", "pw_ann_|@|_u/w2"].sort()
        );
    });

    it("keeps what was already saved under the new name, and the longer lifetime", async () => {
        const { redis, keys, lifetimes } = store(
            { [room]: { door: "open", lamp: "on" }, [renamed]: { door: "shut" } },
            { [room]: 900, [renamed]: 60 }
        );
        await moveRoomVariables(redis, [{ from: "/@/u/w/r", to: "/@/u/w/studio" }], []);
        expect(Object.fromEntries(keys)).toEqual({ [renamed]: { door: "shut", lamp: "on" } });
        expect(lifetimes.get(renamed)).toBe(900);
    });
});
