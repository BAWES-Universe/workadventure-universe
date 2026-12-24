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

function write(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Storage off or full: the choice lasts until the page closes.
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

function uses(): Record<string, number> {
    try {
        const stored: unknown = JSON.parse(read(USES_KEY) ?? "{}");
        return typeof stored === "object" && stored !== null ? (stored as Record<string, number>) : {};
    } catch {
        return {};
    }
}

/** Counts a pick, by the emoji without a skin tone. */
export function recordUse(char: string): void {
    const counts = uses();
    counts[char] = (counts[char] ?? 0) + 1;
    write(USES_KEY, JSON.stringify(counts));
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

/** The database of the picker the chat used before (emoji-picker-element), or undefined when there is none. */
function openOldDatabase(): Promise<IDBDatabase | undefined> {
    return new Promise((resolve) => {
        const open = indexedDB.open("emoji-picker-element-en");
        // Only asked for a database that is not there: don't leave an empty one behind.
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onsuccess = () => resolve(open.result);
        open.onerror = (event) => {
            event.preventDefault();
            resolve(undefined);
        };
    });
}

/** Brings over the skin tone and the often used emoji chosen in the picker used before, once. */
export async function importOldChoices(): Promise<void> {
    if (read(IMPORTED_KEY) !== null || typeof indexedDB === "undefined") return;
    write(IMPORTED_KEY, "1");
    const database = await openOldDatabase();
    if (!database) return;
    try {
        const transaction = database.transaction(["keyvalue", "favorites"], "readonly");
        const favorites = transaction.objectStore("favorites");
        const [tone, chars, counts] = await Promise.all([
            request(transaction.objectStore("keyvalue").get("skinTone")),
            request(favorites.getAllKeys()),
            request(favorites.getAll()),
        ]);
        if (read(TONE_KEY) === null && asTone(tone) > 0) chooseSkinTone(asTone(tone));
        const merged = uses();
        chars.forEach((char, index) => {
            if (typeof char !== "string") return;
            const key = standardForm(char);
            merged[key] = (merged[key] ?? 0) + Number(counts[index] ?? 0);
        });
        write(USES_KEY, JSON.stringify(merged));
    } finally {
        database.close();
    }
}
