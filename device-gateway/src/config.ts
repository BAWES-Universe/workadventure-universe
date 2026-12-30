// Settings come from the environment. The gateway knows Orbit's address, its own token and the bot server's address, and
// nothing else.
import { BlockList, isIP } from "node:net";
import type { GatewayOptions } from "./server.ts";

// Addresses only this machine or its own network can reach
const inside = new BlockList();
for (const [address, bits] of [
    ["127.0.0.0", 8],
    ["10.0.0.0", 8],
    ["172.16.0.0", 12],
    ["192.168.0.0", 16],
    ["169.254.0.0", 16],
    ["100.64.0.0", 10],
] as const)
    inside.addSubnet(address, bits);
inside.addAddress("::1", "ipv6");
inside.addSubnet("fc00::", 7, "ipv6");
inside.addSubnet("fe80::", 10, "ipv6");

/**
 * Whether an address is plain http to a host that is not this machine or on its own network. Such a network's hosts are
 * private addresses, one-word names, and names ending in .localhost, .local, .internal or .home.arpa.
 */
export function plainToPublic(url: string): boolean {
    const parsed = URL.parse(url);
    if (parsed?.protocol !== "http:") return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    const family = isIP(host);
    if (family) return !inside.check(host, family === 6 ? "ipv6" : "ipv4");
    return host.includes(".") && !/\.(localhost|local|internal|home\.arpa)$/.test(host);
}

const int = (value: string | undefined, fallback: number): number => {
    const parsed = Number.parseInt(value ?? "", 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): GatewayOptions {
    return {
        port: int(env.DEVICE_GATEWAY_PORT, 8840),
        host: env.DEVICE_GATEWAY_HOST || "127.0.0.1",
        orbitUrl: (env.ADMIN_API_URL ?? "").trim().replace(/\/+$/, ""),
        token: (env.BRICK_DEVICE_GATEWAY_TOKEN ?? "").trim(),
        botUrl: (env.BOT_SERVER_URL ?? "").trim().replace(/\/+$/, "") || undefined,
        trustedProxies: int(env.DEVICE_GATEWAY_TRUSTED_PROXIES, 0),
    };
}

/** Why the gateway must not start, or null. */
export function startupProblem(options: GatewayOptions): string | null {
    if (!options.token) return "BRICK_DEVICE_GATEWAY_TOKEN is not set.";
    if (!/^https?:\/\/[^/]+/.test(options.orbitUrl) || !URL.canParse(options.orbitUrl))
        return "ADMIN_API_URL (Orbit's address) is not set.";
    if (plainToPublic(options.orbitUrl)) return "ADMIN_API_URL is plain http to a public address. Use https.";
    if (options.botUrl && (!/^https?:\/\/[^/]+/.test(options.botUrl) || !URL.canParse(options.botUrl)))
        return "BOT_SERVER_URL is not an address.";
    // A turn's ticket and its recording go there
    if (options.botUrl && plainToPublic(options.botUrl))
        return "BOT_SERVER_URL is plain http to a public address. Use https.";
    return null;
}

/** What the gateway starts with but should not go unnoticed, or null. */
export function startupWarning(options: GatewayOptions): string | null {
    if (!/^http:\/\/(?!(localhost|127(\.\d+){3}|\[::1\])(:\d+)?(\/|$))/i.test(options.orbitUrl)) return null;
    return "ADMIN_API_URL is plain http to another machine: the gateway's token and what devices send can be read on the way. Use https unless that network is private.";
}
