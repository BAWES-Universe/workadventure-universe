/**
 * Which network addresses a Brick may fetch from on someone's behalf: public ones only. Everything private, loopback,
 * link-local (cloud metadata), shared, reserved, multicast or documentation is refused, including an IPv4 address hidden
 * inside an IPv6 one (mapped, NAT64, 6to4).
 */
import { BlockList, isIP } from 'net';

const refused = new BlockList();
for (const [net, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
] as const) {
    refused.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
    ['::', 128],
    ['::1', 128],
    ['100::', 64],
    // 64:ff9b:1::/48 (RFC 8215): the local-use NAT64 range, a network's own
    ['64:ff9b:1::', 48],
    ['2001::', 23],
    ['2001:db8::', 32],
    // 3fff::/20 (RFC 9637): documentation space; 5f00::/16 (RFC 9602): SRv6 SIDs; neither is reachable from the internet
    ['3fff::', 20],
    ['5f00::', 16],
    ['fc00::', 7],
    ['fe80::', 10],
    ['fec0::', 10],
    ['ff00::', 8],
] as const) {
    refused.addSubnet(net, prefix, 'ipv6');
}

/** The IPv4 address an IPv6 one carries (mapped `::ffff:a.b.c.d`, SIIT `::ffff:0:a.b.c.d`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`), or undefined. */
function embeddedV4(ip: string): string | undefined {
    // Expand to eight groups
    const halves = ip.toLowerCase().split('::');
    if (halves.length > 2) return undefined;
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    // A dotted tail (::ffff:1.2.3.4) is two groups
    const dotted = (groups: string[]): string[] => {
        const last = groups[groups.length - 1];
        if (last && last.includes('.')) {
            const parts = last.split('.').map(Number);
            if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return groups;
            return [...groups.slice(0, -1), ((parts[0] << 8) | parts[1]).toString(16), ((parts[2] << 8) | parts[3]).toString(16)];
        }
        return groups;
    };
    const a = dotted(head);
    const b = dotted(tail);
    const fill = 8 - a.length - b.length;
    if (fill < 0 || (halves.length === 1 && fill !== 0)) return undefined;
    const groups = [...a, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...b].map((g) => parseInt(g || '0', 16));
    if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return undefined;
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    // ::ffff:a.b.c.d and the older ::a.b.c.d form
    if (groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) return v4(groups[6], groups[7]);
    // ::ffff:0:a.b.c.d (SIIT, ::ffff:0:0/96)
    if (groups.slice(0, 4).every((g) => g === 0) && groups[4] === 0xffff && groups[5] === 0) return v4(groups[6], groups[7]);
    // 64:ff9b::/96 (NAT64)
    if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) return v4(groups[6], groups[7]);
    // 2002::/16 (6to4): the IPv4 address is the next 32 bits
    if (groups[0] === 0x2002) return v4(groups[1], groups[2]);
    return undefined;
}

/** True only for an address anyone on the internet can reach: never an address inside a network. */
export function isPublicAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 0) return false;
    if (family === 4) return !refused.check(address, 'ipv4');
    if (refused.check(address, 'ipv6')) return false;
    const inside = embeddedV4(address);
    if (inside && !isPublicAddress(inside)) return false;
    return true;
}
