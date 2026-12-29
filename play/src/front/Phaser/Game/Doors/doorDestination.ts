/** What a typed or pasted destination means: an address the exit can use, or nothing. */
export function parseDoorLink(text: string): string | undefined {
    const value = text.trim();
    if (value.startsWith("/@/") || value.startsWith("/_/") || value.startsWith("/*/")) return value;
    if (!/^(https?:\/\/)?[^\s/?#]+\.[^\s]+/i.test(value) && !/^https?:\/\/localhost[:/]/i.test(value)) {
        return undefined;
    }
    try {
        const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
        return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
    } catch {
        return undefined;
    }
}

/** The name shown above a door that leads to a link: the room's part of a room address, else the site. */
export function doorLinkName(link: string, base: string): string {
    const url = new URL(link, base);
    const parts = url.pathname.split("/").filter((part) => part !== "");
    if (parts[0] === "@" && parts.length >= 4) return decodeURIComponent(parts[3]);
    return url.hostname;
}

/** Whether two room addresses are the same room, however each is written. */
export function sameRoom(first: string, second: string, base: string): boolean {
    try {
        const a = new URL(first, base);
        const b = new URL(second, base);
        return a.origin === b.origin && a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "");
    } catch {
        return false;
    }
}
