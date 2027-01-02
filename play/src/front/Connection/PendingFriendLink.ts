import { FRIEND_CODE_PATTERN } from "../../common/FriendLink";

/**
 * The friend link a player opened, kept on the device until the room is joined and their card can show: the address
 * loses its "#friend=" on the way in (the last room, or signing in, replaces it).
 */
const KEY = "pendingFriendLink";
const KEEP_MS = 60 * 60 * 1000;

export function rememberFriendLink(code: string, now = Date.now()): void {
    try {
        localStorage.setItem(KEY, JSON.stringify({ code, until: now + KEEP_MS }));
    } catch (e) {
        console.warn("Friend link: could not keep it", e);
    }
}

/** The link waiting to be shown, if any; it is forgotten once taken. */
export function takeFriendLink(now = Date.now()): string | undefined {
    try {
        const kept = localStorage.getItem(KEY);
        if (!kept) return undefined;
        localStorage.removeItem(KEY);
        const { code, until } = JSON.parse(kept) as { code?: unknown; until?: unknown };
        if (typeof code !== "string" || !FRIEND_CODE_PATTERN.test(code)) return undefined;
        return typeof until === "number" && until > now ? code : undefined;
    } catch (e) {
        console.warn("Friend link: could not read it", e);
        return undefined;
    }
}

/** Takes "friend=<code>" out of the address, keeping the code for later. Run before anything reads the address. */
export function captureFriendLink(): void {
    const parts = window.location.hash.substring(1).split("&").filter(Boolean);
    const index = parts.findIndex((part) => part.startsWith("friend="));
    if (index === -1) return;
    const code = parts[index].substring("friend=".length);
    if (FRIEND_CODE_PATTERN.test(code)) rememberFriendLink(code);
    parts.splice(index, 1);
    const hash = parts.length > 0 ? `#${parts.join("&")}` : "";
    window.history.replaceState(
        window.history.state,
        document.title,
        window.location.pathname + window.location.search + hash
    );
}
