import { describe, expect, it } from "vitest";
import { safeToSendTo } from "../src/address.ts";
import { optionsFromEnv, startupProblem } from "../src/config.ts";

describe("where a ticket and a recording may be sent", () => {
    it("is https, or plain http on a private network", () => {
        for (const address of [
            "https://bot-server.example.com",
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://[::1]:3000",
            "http://bots:3000",
            "http://bots.internal",
            "http://10.0.0.5",
            "http://172.20.0.3",
            "http://192.168.1.4",
        ])
            expect(safeToSendTo(address), address).toBe(true);
        for (const address of [
            "http://bot-server.example.com",
            "http://8.8.8.8",
            "http://172.32.0.1",
            "http://[2001:db8::1]",
            "ftp://bots",
            "nonsense",
        ])
            expect(safeToSendTo(address), address).toBe(false);
    });

    it("keeps the gateway from starting with a bot server on a public plain-http address", () => {
        const env = { BRICK_DEVICE_GATEWAY_TOKEN: "t", ADMIN_API_URL: "https://orbit.example.com" };
        expect(startupProblem(optionsFromEnv({ ...env, BOT_SERVER_URL: "http://bots.example.com" }))).toContain(
            "BOT_SERVER_URL must be https"
        );
        expect(startupProblem(optionsFromEnv({ ...env, BOT_SERVER_URL: "http://bots:3000" }))).toBeNull();
    });
});
