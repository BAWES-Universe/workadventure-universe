// What this device remembers for the emoji panel: the skin tone chosen and how often each emoji was picked.
import { writable } from "svelte/store";
import { standardForm, type Emoji, type SkinTone } from "./emojiData";

const TONE_KEY = "emojiSkinTone";
const USES_KEY = "emojiUses";
/** Set once the choices made in the picker used before have been brought over. */
const IMPORTED_KEY = "emojiChoicesImported";

/** Shown until the person has picked enough of their own. */
const COMMON = ["👍", "❤️", "😂", "🙏", "🔥", "🎉", "😍", "👏", "😊", "😭", "😘", "🙌"];

function read(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function write(key: string, value: string): boolean {
    try {
        localStorage.setItem(key, value);
        return true;
    } catch {
        // Storage off or full: the choice lasts until the page closes.
        return false;
    }
}

function asTone(value: unknown): SkinTone {
    const tone = Number(value);
    return tone === 1 || tone === 2 || tone === 3 || tone === 4 || tone === 5 ? tone : 0;
}

export const skinTone = writable<SkinTone>(asTone(read(TONE_KEY)));

export function chooseSkinTone(tone: SkinTone): void {
    skinTone.set(tone);
    write(TONE_KEY, String(tone));
}

/** The counts storage would not take: they last until the page closes. */
let unsaved: Record<string, number> | undefined;

function uses(): Record<string, number> {
    if (unsaved) return { ...unsaved };
    try {
        const stored: unknown = JSON.parse(read(USES_KEY) ?? "{}");
        return typeof stored === "object" && stored !== null ? (stored as Record<string, number>) : {};
    } catch {
        return {};
    }
}

/** False when storage would not take them. */
function keepUses(counts: Record<string, number>): boolean {
    const saved = write(USES_KEY, JSON.stringify(counts));
    unsaved = saved ? undefined : counts;
    return saved;
}

/** How often each emoji was picked on this device. */
export function useCounts(): Record<string, number> {
    return uses();
}

/** Counts a pick, by the emoji without a skin tone. */
export function recordUse(char: string): void {
    const counts = uses();
    counts[char] = (counts[char] ?? 0) + 1;
    keepUses(counts);
}

/** The person's most picked emoji, then common ones, up to `limit`. */
export function frequentEmojis(emojis: Emoji[], limit: number): Emoji[] {
    const byChar = new Map(emojis.map((emoji) => [emoji.char, emoji]));
    const counts = uses();
    const picked = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    const found: Emoji[] = [];
    for (const char of new Set([...picked, ...COMMON])) {
        const emoji = byChar.get(char);
        if (emoji) found.push(emoji);
        if (found.length === limit) break;
    }
    return found;
}

function request<T>(from: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        from.onsuccess = () => resolve(from.result);
        from.onerror = () => reject(from.error ?? new Error("IndexedDB request failed"));
    });
}

/** The database of the picker the chat used before (emoji-picker-element), or null when there is none. */
function openOldDatabase(): Promise<IDBDatabase | null> {
    return new Promise((resolve, reject) => {
        let missing = false;
        const open = indexedDB.open("emoji-picker-element-en");
        // Only asked for a database that is not there: don't leave an empty one behind.
        open.onupgradeneeded = () => {
            missing = true;
            open.transaction?.abort();
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = (event) => {
            event.preventDefault();
            if (missing) resolve(null);
            else reject(open.error ?? new Error("IndexedDB would not open"));
        };
    });
}

/** False when what was read could not be saved. Running it twice leaves the same choices as running it once. */
async function copyOldChoices(database: IDBDatabase): Promise<boolean> {
    const transaction = database.transaction(["keyvalue", "favorites"], "readonly");
    const favorites = transaction.objectStore("favorites");
    const [tone, chars, counts] = await Promise.all([
        request(transaction.objectStore("keyvalue").get("skinTone")),
        request(favorites.getAllKeys()),
        request(favorites.getAll()),
    ]);
    if (read(TONE_KEY) === null && asTone(tone) > 0) chooseSkinTone(asTone(tone));
    const old: Record<string, number> = {};
    chars.forEach((char, index) => {
        if (typeof char !== "string") return;
        const key = standardForm(char);
        old[key] = (old[key] ?? 0) + Number(counts[index] ?? 0);
    });
    const merged = uses();
    // The higher count, not the sum: a second run must not count the old picks again.
    for (const [char, count] of Object.entries(old)) merged[char] = Math.max(merged[char] ?? 0, count);
    return keepUses(merged);
}

/**
 * Brings over the skin tone and the often used emoji chosen in the picker used before. Marked as done only once they are
 * saved, so a failure is tried again the next time the panel is opened.
 */
export async function importOldChoices(): Promise<void> {
    if (read(IMPORTED_KEY) !== null || typeof indexedDB === "undefined") return;
    const database = await openOldDatabase();
    if (database) {
        try {
            if (!(await copyOldChoices(database))) return;
        } finally {
            database.close();
        }
    }
    write(IMPORTED_KEY, "1");
}
