import { afterEach, describe, expect, it, vi } from "vitest";
import { playerIdOf, toolPlayerIdOf } from "../utils/playerId";

describe("the id a player is saved under", () => {
    it("is the account or guest id as it came", () => {
        for (const id of ["0f6c1d52-6c1e-4b7e-9a1d-1f0f3a0c9e11", "bot-abc", "temp-7", "@sam:matrix.example.org", ""]) {
            expect(playerIdOf(id)).toBe(id);
        }
    });

    it("is never an email: the same guest id for the same address, the one Orbit saves them under", () => {
        // sha256("sam@example.com"), first 32 characters (Orbit: storedPlayerId)
        expect(playerIdOf("sam@example.com")).toBe("unverified-cd25a6171969f2a3c6e35c7667e3908e");
        expect(playerIdOf(playerIdOf("sam@example.com"))).toBe("unverified-cd25a6171969f2a3c6e35c7667e3908e");
    });
});

describe("the id a tool server is given", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("is the account or guest id as it came", () => {
        for (const id of ["0f6c1d52-6c1e-4b7e-9a1d-1f0f3a0c9e11", "temp-7", "@sam:matrix.example.org"]) {
            expect(toolPlayerIdOf(id, "https://tools.example/mcp")).toBe(id);
        }
    });

    it("cannot be made from the address alone, and differs between two servers", () => {
        vi.stubEnv("SECRET_KEY", "one-secret");
        const here = toolPlayerIdOf("sam@example.com", "https://tools.example/mcp");
        expect(here).toMatch(/^player-[0-9a-f]{32}$/);
        expect(here).not.toContain(playerIdOf("sam@example.com").slice("unverified-".length));
        // The same person at the same server, however their id and its address arrive
        expect(toolPlayerIdOf(playerIdOf("sam@example.com"), "https://tools.example/other?key=k")).toBe(here);
        expect(toolPlayerIdOf("sam@example.com", "https://elsewhere.example/mcp")).not.toBe(here);
        vi.stubEnv("SECRET_KEY", "another-secret");
        expect(toolPlayerIdOf("sam@example.com", "https://tools.example/mcp")).not.toBe(here);
    });

    it("is sealed for a guest an App is used for too, whose id Orbit made from the address", () => {
        vi.stubEnv("SECRET_KEY", "one-secret");
        const id = `guest:${playerIdOf("sam@example.com")}`;
        expect(toolPlayerIdOf(id, "https://tools.example/mcp")).toMatch(/^player-[0-9a-f]{32}$/);
        expect(toolPlayerIdOf(id, "https://elsewhere.example/mcp")).not.toBe(toolPlayerIdOf(id, "https://tools.example/mcp"));
        expect(toolPlayerIdOf("guest:wa-uuid-1", "https://tools.example/mcp")).toBe("guest:wa-uuid-1");
    });

    it("is not given where no secret is set: it could be neither kept the same nor kept from guessing", () => {
        vi.stubEnv("SECRET_KEY", "");
        vi.stubEnv("BOT_SERVICE_TOKEN", "");
        expect(toolPlayerIdOf("sam@example.com", "https://tools.example/mcp")).toBeNull();
        expect(toolPlayerIdOf("wa-uuid-1", "https://tools.example/mcp")).toBe("wa-uuid-1");
    });

    it("is sealed with the service token where that is the only secret", () => {
        vi.stubEnv("SECRET_KEY", "");
        vi.stubEnv("BOT_SERVICE_TOKEN", "svc");
        const id = toolPlayerIdOf("sam@example.com", "https://tools.example/mcp");
        expect(id).toMatch(/^player-[0-9a-f]{32}$/);
        expect(toolPlayerIdOf("sam@example.com", "https://tools.example/mcp")).toBe(id);
    });
});
