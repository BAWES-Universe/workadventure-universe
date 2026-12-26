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
 * Whether the admin token may be sent to this address: https anywhere, plain http only to this machine or a private
 * network. The same rule as the bot server's (bots/server/adminApiUrl.ts), which this image cannot import.
 */
export function mayCarryToken(address: string): boolean {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return false;
    }
    if (url.protocol === "https:") return true;
    if (url.protocol !== "http:") return false;

    const written = url.hostname.toLowerCase();
    // A closing dot reaches the same host, so the names below are read without it
    const hostname = written.replace(/\.$/, "");
    if (hostname.startsWith("[")) {
        const mapped = hostname.match(/^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/);
        if (mapped) {
            const high = parseInt(mapped[1], 16);
            return isPrivateIPv4(high >> 8, high & 0xff);
        }
        return /^\[(::1\]$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(hostname);
    }
    if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
    if ([".internal", ".local", ".lan", ".svc"].some((suffix) => hostname.endsWith(suffix))) return true;
    // A docker compose service name, e.g. http://admin:3000. With a closing dot it would be asked of public DNS
    if (!written.includes(".")) return true;

    const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    return !!ipv4 && isPrivateIPv4(Number(ipv4[1]), Number(ipv4[2]));
}
