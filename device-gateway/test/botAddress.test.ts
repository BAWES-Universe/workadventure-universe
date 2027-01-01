import { describe, expect, it } from "vitest";
import { optionsFromEnv, startupProblem } from "../src/config.ts";

describe("where a turn's ticket and recording may be sent", () => {
    const env = { BRICK_DEVICE_GATEWAY_TOKEN: "t", ADMIN_API_URL: "https://orbit.example.com" };
    const problem = (BOT_SERVER_URL: string) => startupProblem(optionsFromEnv({ ...env, BOT_SERVER_URL }));

    it("is https, or plain http on the gateway's own network", () => {
        for (const address of ["https://bot-server.example.com", "http://bots:3000", "http://127.0.0.1:3000"])
            expect(problem(address), address).toBeNull();
    });

    it("keeps the gateway from starting with a bot server on a public plain-http address", () => {
        for (const address of ["http://bots.example.com", "http://8.8.8.8"])
            expect(problem(address), address).toContain("BOT_SERVER_URL is plain http");
        expect(problem("nonsense")).toBe("BOT_SERVER_URL is not an address.");
    });
});
