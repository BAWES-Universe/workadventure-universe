/** Loopback, the private ranges, link local and the shared range that overlay networks use (100.64/10). */
function isPrivateIPv4(a: number, b: number): boolean {
    return (
        a === 127 ||
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254) ||
        (a === 100 && b >= 64 && b <= 127)
    );
}

/**
 * Where the bot server's secrets may go. The admin and service tokens, Orbit sessions and keys all travel to
 * ADMIN_API_URL, so plain http is only for this machine or a private network. Nothing here reads NODE_ENV: the bot
 * server's image does not set it.
 */
export function isPrivateHttp(url: URL): boolean {
    if (url.protocol !== "http:") return false;

    const written = url.hostname.toLowerCase();
    // A closing dot (a fully qualified name) reaches the same host, so the names below are read without it
    const hostname = written.replace(/\.$/, "");
    // An IPv6 address has no dot, so it is judged before the single-label names: loopback, unique local, link local,
    // and an IPv4 address written as IPv6 (which URL turns into two hex groups)
    if (hostname.startsWith("[")) {
        const mapped = hostname.match(/^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/);
        if (mapped) {
            const high = parseInt(mapped[1], 16);
            return isPrivateIPv4(high >> 8, high & 0xff);
        }
        return /^\[(::1\]$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(hostname);
    }
    if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
    // Names kept for private networks: Docker and cloud hosts (.internal), mDNS (.local), home routers (.lan) and
    // Kubernetes services (.svc)
    if ([".internal", ".local", ".lan", ".svc"].some((suffix) => hostname.endsWith(suffix))) return true;
    // A docker compose service name, e.g. http://admin:3000. With a closing dot it would be asked of public DNS
    if (!written.includes(".")) return true;

    const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!ipv4) return false;
    return isPrivateIPv4(Number(ipv4[1]), Number(ipv4[2]));
}

/**
 * Takes ADMIN_API_URL out of the settings when it is plain http to a public host (or no URL at all), so that nothing in
 * this process sends a secret there: the bot server then runs as it does without Orbit, and says why.
 */
export function dropUnsafeAdminApiUrl(env: Record<string, string | undefined> = process.env): void {
    const value = env.ADMIN_API_URL;
    if (!value) return;
    try {
        const url = new URL(value);
        if (url.protocol === "https:" || isPrivateHttp(url)) return;
    } catch {
        // Not a URL: dropped like an unsafe one
    }
    delete env.ADMIN_API_URL;
    console.error("[BotServer] ADMIN_API_URL ignored: it must be https, or http to a local or private host");
}
