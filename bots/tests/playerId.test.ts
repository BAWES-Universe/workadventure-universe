import { describe, expect, it } from "vitest";
import { playerIdOf } from "../utils/playerId";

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
