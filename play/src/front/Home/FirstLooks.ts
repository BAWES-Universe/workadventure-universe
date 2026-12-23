import type { WokaData } from "../Components/Woka/WokaTypes";
import { wokaBodyPartOrder } from "../Components/Woka/WokaData";

/** How many avatars the first page shows at once: the others are one tap away. */
export const QUICK_AVATARS = 7;

function shuffled<T>(all: T[], random: () => number): T[] {
    const left = [...all];
    const out: T[] = [];
    while (left.length > 0) out.push(...left.splice(Math.floor(random() * left.length), 1));
    return out;
}

/** Whether every part of an avatar is there to wear in this room. */
export function canBeWorn(avatar: string[], catalog: WokaData): boolean {
    const all = new Set(
        wokaBodyPartOrder.flatMap((part) =>
            (catalog[part]?.collections ?? []).flatMap(({ textures }) => textures.map(({ id }) => id))
        )
    );
    return avatar.length > 0 && avatar.every((id) => all.has(id));
}

/** A few of the avatars everyone can wear, by chance, so that not every new person looks the same. */
export function quickAvatars(catalog: WokaData, random: () => number = Math.random): string[][] {
    const everyones = catalog.woka?.collections[0]?.textures ?? [];
    return shuffled(everyones, random)
        .slice(0, QUICK_AVATARS)
        .map(({ id }) => [id]);
}

const same = (one: string[], other: string[]) => one.length === other.length && one.every((id, i) => id === other[i]);

/** The row with the worn one in it: where it stands already, or first. */
export function withWorn(row: string[][], worn: string[]): string[][] {
    if (worn.length === 0 || row.some((avatar) => same(avatar, worn))) return row;
    return [worn, ...row].slice(0, QUICK_AVATARS);
}

/** Any other one than this. */
export function anyOther<T>(all: T[], than: T, random: () => number = Math.random): T | undefined {
    const others = all.filter((one) => one !== than);
    return others[Math.floor(random() * others.length)];
}
