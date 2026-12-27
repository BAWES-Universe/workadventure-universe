import { describe, expect, it } from "vitest";
import { clientAddress } from "../../src/pusher/services/Meet/clientAddress";

describe("clientAddress", () => {
    it("takes the address our proxy wrote, not what the visitor sent before it", () => {
        expect(clientAddress("172.18.0.2", "203.0.113.9")).toBe("203.0.113.9");
        expect(clientAddress("::ffff:10.0.0.5", "1.1.1.1, 203.0.113.9")).toBe("203.0.113.9");
        expect(clientAddress("127.0.0.1", "1.1.1.1, 203.0.113.9, 10.0.0.7")).toBe("203.0.113.9");
    });

    it("believes nothing a visitor who connects directly says", () => {
        expect(clientAddress("198.51.100.4", "1.1.1.1")).toBe("198.51.100.4");
    });

    it("keeps to the connection's own address when nothing usable is forwarded", () => {
        expect(clientAddress("10.0.0.5", undefined)).toBe("10.0.0.5");
        expect(clientAddress("10.0.0.5", "unknown")).toBe("10.0.0.5");
        expect(clientAddress(undefined, "1.1.1.1")).toBe("");
    });

    it("counts an IPv6 visitor by their /64", () => {
        expect(clientAddress("fd00::1", "2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
        expect(clientAddress("::1", "2001:0DB8:0001:0002::9")).toBe("2001:db8:1:2::/64");
        expect(clientAddress("2001:db8::7", undefined)).toBe("2001:db8:0:0::/64");
    });
});
