// Settings come from the environment. The gateway knows Orbit's address, its own token and the bot server's address, and
// nothing else.
import { safeToSendTo } from "./address.ts";
import type { GatewayOptions } from "./server.ts";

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
    if (!/^https?:\/\/[^/]+/.test(options.orbitUrl)) return "ADMIN_API_URL (Orbit's address) is not set.";
    if (options.botUrl && !/^https?:\/\/[^/]+/.test(options.botUrl)) return "BOT_SERVER_URL is not an address.";
    // A turn's ticket and its recording go there
    if (options.botUrl && !safeToSendTo(options.botUrl))
        return "BOT_SERVER_URL must be https unless the bot server is on a private network.";
    return null;
}

/** What the gateway starts with but should not go unnoticed, or null. */
export function startupWarning(options: GatewayOptions): string | null {
    if (!/^http:\/\/(?!(localhost|127(\.\d+){3}|\[::1\])(:\d+)?(\/|$))/i.test(options.orbitUrl)) return null;
    return "ADMIN_API_URL is plain http to another machine: the gateway's token and what devices send can be read on the way. Use https unless that network is private.";
}
