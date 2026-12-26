import { afterEach, describe, expect, it, vi } from "vitest";
import { dropUnsafeAdminApiUrl, isPrivateHttp } from "../server/adminApiUrl";

const kept = (url: string) => {
    const env: Record<string, string | undefined> = { ADMIN_API_URL: url, NODE_ENV: undefined };
    dropUnsafeAdminApiUrl(env);
    return env.ADMIN_API_URL === url;
};

describe("where the bot server may send its secrets", () => {
    afterEach(() => vi.restoreAllMocks());

    it("keeps https, and plain http on this machine or a private network", () => {
        for (const url of [
            "https://orbit.example.com",
            "https://[2001:db8::1]",
            "http://localhost:3000",
            "http://admin:3000",
            "http://admin.universe.svc.cluster.local",
            "http://192.168.1.20",
            "http://[::1]:3000",
            "http://[fd00::1]:3000",
            "http://[fe80::1]",
            "http://admin.ns.svc:3000",
            "http://admin.ns.svc.cluster.local.:3000",
            "http://localhost.:3000",
            "http://orbit.lan.",
            "http://orbit.lan",
            "http://100.64.0.1",
            "http://100.127.255.254",
            "http://169.254.10.2",
            "http://[::ffff:192.168.1.20]:3000",
            "http://[::ffff:127.0.0.1]",
        ]) {
            expect(kept(url), url).toBe(true);
        }
    });

    it("drops plain http to a public host, whatever NODE_ENV says", () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        for (const url of [
            "http://orbit.example.com",
            "http://8.8.8.8",
            "http://[2001:db8::1]:3000",
            "http://[::ffff:8.8.8.8]",
            "http://100.128.0.1",
            "http://orbit.example.com.",
            "http://ai.",
            "orbit.example.com",
        ]) {
            expect(kept(url), url).toBe(false);
        }
        expect(error).toHaveBeenCalledTimes(8);
    });

    it("leaves an unset address alone", () => {
        const env: Record<string, string | undefined> = {};
        dropUnsafeAdminApiUrl(env);
        expect(env).toEqual({});
    });

    it("does not call a public IPv6 address private", () => {
        expect(isPrivateHttp(new URL("http://[2606:4700::1111]"))).toBe(false);
    });
});
