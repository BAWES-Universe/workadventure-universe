import { BlockList, isIP } from "node:net";

/**
 * Addresses that are only found inside a deployment (RFC 1918, RFC 6598, RFC 3927, RFC 4193 and loopback): a request
 * from one of these comes through a proxy of ours, so what it says about who it forwards is read.
 */
const internal = new BlockList();
internal.addSubnet("10.0.0.0", 8);
internal.addSubnet("172.16.0.0", 12);
internal.addSubnet("192.168.0.0", 16);
internal.addSubnet("100.64.0.0", 10);
internal.addSubnet("169.254.0.0", 16);
internal.addSubnet("127.0.0.0", 8);
internal.addAddress("::1", "ipv6");
internal.addSubnet("fc00::", 7, "ipv6");
internal.addSubnet("fe80::", 10, "ipv6");

/**
 * The address a request is counted under. `X-Forwarded-For` is read from the right, the end our own proxies write, and
 * only past internal addresses: the first one that is not is the visitor's, and whatever stands before it was sent by
 * them. (Express's `req.ip` takes the left end here, which the visitor chooses.)
 *
 * An IPv6 visitor is counted by their /64, the block one subscriber is given (RFC 6177).
 */
export function clientAddress(socketAddress: string | undefined, forwardedFor: string | undefined): string {
    let address = plain(socketAddress ?? "");
    const forwarded = forwardedFor?.split(",") ?? [];
    while (isInternal(address)) {
        const before = plain(forwarded.pop()?.trim() ?? "");
        if (!isIP(before)) break;
        address = before;
    }
    return isIP(address) === 6 ? prefix64(address) : address;
}

/** An IPv4 address written as IPv6 is the IPv4 address. */
function plain(address: string): string {
    return address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
}

function isInternal(address: string): boolean {
    const family = isIP(address);
    return family !== 0 && internal.check(address, family === 6 ? "ipv6" : "ipv4");
}

function prefix64(address: string): string {
    const [head, tail] = address.split("%")[0].toLowerCase().split("::");
    const groups = head ? head.split(":") : [];
    if (tail !== undefined) {
        const rest = tail ? tail.split(":") : [];
        while (groups.length + rest.length < 8) groups.push("0");
        groups.push(...rest);
    }
    return `${groups
        .slice(0, 4)
        .map((group) => parseInt(group, 16).toString(16))
        .join(":")}::/64`;
}
