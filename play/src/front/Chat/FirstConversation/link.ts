import { writable } from "svelte/store";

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

const resumeKey = "universe.resumeConversation";
// The sign-in redirect returns to the room's key without its fragment. Carry only the destination in this tab.
export function rememberContact(link: Contact) {
    const name = link.kind === "room" ? "chatRoomId" : link.kind === "brick" ? "brickId" : "chatId";
    try {
        sessionStorage.setItem(
            resumeKey,
            JSON.stringify({ hash: "#" + name + "=" + encodeURIComponent(link.id), at: Date.now() })
        );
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
export function waitForMapTap(contact: Contact): Promise<void> {
    return new Promise((resolve) => {
        let left = false;
        beforeMap.set({
            contact,
            go: () => {
                if (left) return;
                left = true;
                beforeMap.set(undefined);
                resolve();
            },
        });
    });
}
