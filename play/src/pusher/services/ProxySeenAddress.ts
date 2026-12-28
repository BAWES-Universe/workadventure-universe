import type { Request } from "express";

/**
 * The address our own proxy saw: the last entry of X-Forwarded-For is the one it added itself, as the bot server reads
 * it. `req.ip` would be the first one, which the caller writes. Without a proxy, the socket's.
 */
export function proxySeenAddress(req: Pick<Request, "headers" | "socket">): string | undefined {
    const forwarded = req.headers["x-forwarded-for"];
    const chain = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded ?? "").split(",");
    return (chain[chain.length - 1].trim() || req.socket.remoteAddress)?.slice(0, 100);
}
