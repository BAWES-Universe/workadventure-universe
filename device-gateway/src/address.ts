/**
 * Whether what is sent to this address is kept from the way there: https, or plain http to a host that only exists on a
 * private network (loopback, *.localhost, *.internal, a single-label name, or a private IPv4 range).
 */
export function safeToSendTo(address: string): boolean {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return false;
    }
    if (url.protocol === "https:") return true;
    if (url.protocol !== "http:") return false;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host === "[::1]") return true;
    if (host.endsWith(".internal")) return true;
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
    if (ipv4) {
        const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
        return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    }
    // A service name on a container network
    return !host.includes(".") && !host.startsWith("[");
}
