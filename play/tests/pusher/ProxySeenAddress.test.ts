import { describe, expect, it } from "vitest";
import { proxySeenAddress } from "../../src/pusher/services/ProxySeenAddress";

const request = (forwarded?: string, remoteAddress = "10.0.0.2") =>
    ({
        headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
        socket: { remoteAddress },
    } as unknown as Parameters<typeof proxySeenAddress>[0]);

describe("the address a guest's uses are counted by", () => {
    it("is the one our own proxy added, whatever the caller wrote before it", () => {
        expect(proxySeenAddress(request("198.51.100.1, 203.0.113.7"))).toBe("203.0.113.7");
        expect(proxySeenAddress(request("203.0.113.7"))).toBe("203.0.113.7");
        expect(proxySeenAddress(request())).toBe("10.0.0.2");
    });
});
