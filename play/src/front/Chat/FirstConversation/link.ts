import { writable } from "svelte/store";
import { v4 as uuid } from "uuid";

export type Contact = { kind: "room" | "brick" | "person"; id: string };

// A map position, Visit or an invitation wins. A bare room address never changes the default launch.
export function contactOf(url: URL): Contact | undefined {
    if (url.pathname !== "/" && !/^\/[~_@*]\//.test(url.pathname)) return;
    if (["invite", "inviteId", "moveToUser", "moveToAvatar", "visit"].some((name) => url.searchParams.has(name)))
        return;
    const match = /^#(chatRoomId|chatId|brickId)=([^&]+)$/.exec(url.hash);
    if (!match) return;
    let id: string;
    try {
        id = decodeURIComponent(match[2]);
    } catch {
        return;
    }
    if (match[1] === "chatRoomId" && /^![\x21-\x7e]+$/.test(id)) return { kind: "room", id };
    if (match[1] === "brickId" && /^[a-zA-Z0-9_-]{1,64}$/.test(id)) return { kind: "brick", id };
    if (match[1] === "chatId" && /^@[^\s:]+:[^\s/]+$/.test(id) && !id.startsWith("@bot_"))
        return { kind: "person", id };
    return;
}

/** A chat link's own fragment. Any other fragment is a start point on the map. */
export function isContactHash(hash: string): boolean {
    return /^#(chatRoomId|chatId|brickId)=/.test(hash);
}

function contactHash(link: Contact): string {
    const name = link.kind === "room" ? "chatRoomId" : link.kind === "brick" ? "brickId" : "chatId";
    return "#" + name + "=" + encodeURIComponent(link.id);
}

const resumeKey = "universe.resumeConversation";
// The sign-in redirect returns to the room's key without its fragment. Carry only the destination in this tab.
export function rememberContact(link: Contact) {
    try {
        sessionStorage.setItem(resumeKey, JSON.stringify({ hash: contactHash(link), at: Date.now() }));
    } catch {
        /* Private storage may be unavailable. */
    }
}
export function launchContact(url: URL, returning: boolean): Contact | undefined {
    const direct = contactOf(url);
    try {
        const raw = sessionStorage.getItem(resumeKey);
        sessionStorage.removeItem(resumeKey);
        if (!raw || url.hash || !returning) return direct;
        const saved = JSON.parse(raw) as { hash: unknown; at: unknown };
        if (typeof saved.hash !== "string" || typeof saved.at !== "number" || Date.now() - saved.at > 600_000) return;
        const back = new URL(url.href);
        back.hash = saved.hash;
        return contactOf(back);
    } catch {
        return direct;
    }
}

export const beforeMap = writable<{ contact: Contact; go: () => void } | undefined>(undefined);

// The address says which chat is on screen until the map is asked for, so a reload (a phone may do one in the
// background) comes back to it.
function keepInAddress(hash: string) {
    history.replaceState(history.state, "", window.location.pathname + window.location.search + hash);
}

export function waitForMapTap(contact: Contact): Promise<void> {
    return new Promise((resolve) => {
        let left = false;
        keepInAddress(contactHash(contact));
        beforeMap.set({
            contact,
            go: () => {
                if (left) return;
                left = true;
                keepInAddress("");
                beforeMap.set(undefined);
                resolve();
            },
        });
    });
}

/** Another chat asked for while the conversation screen is open (a second notification tap): the screen shows it. */
export function showContactBeforeMap(contact: Contact): void {
    beforeMap.update((screen) => {
        if (!screen) return screen;
        keepInAddress(contactHash(contact));
        return { ...screen, contact };
    });
}

// What was typed to someone before there is a chat with them, kept on this device for this account, as drafts are.
const wordsKey = (myChatId: string, address: string) => "universe.firstWords." + myChatId + " " + address;

// The revision distinguishes a later edit, even when someone typed the same words again in another tab.
export type FirstWords = { words: string; revision: string };

export function keepFirstWords(myChatId: string, address: string, words: string): FirstWords | undefined {
    try {
        if (!words.trim()) {
            localStorage.removeItem(wordsKey(myChatId, address));
            return;
        }
        const saved = { words, revision: uuid() };
        localStorage.setItem(wordsKey(myChatId, address), JSON.stringify(saved));
        return saved;
    } catch {
        /* Private storage may be unavailable. */
        return;
    }
}

export function firstWordsFor(myChatId: string, address: string): FirstWords | undefined {
    let raw: string | null;
    try {
        raw = localStorage.getItem(wordsKey(myChatId, address));
    } catch {
        return;
    }
    if (!raw) return;
    try {
        const saved: unknown = JSON.parse(raw);
        if (
            saved &&
            typeof saved === "object" &&
            "words" in saved &&
            typeof saved.words === "string" &&
            "revision" in saved &&
            typeof saved.revision === "string"
        ) {
            return { words: saved.words, revision: saved.revision };
        }
    } catch {
        // Earlier versions stored plain text.
    }
    return { words: raw, revision: raw };
}

export function keptFirstWords(myChatId: string, address: string): string {
    return firstWordsFor(myChatId, address)?.words ?? "";
}

export function forgetFirstWords(myChatId: string, address: string, saved: FirstWords) {
    if (firstWordsFor(myChatId, address)?.revision === saved.revision) keepFirstWords(myChatId, address, "");
}
