import { describe, expect, it } from "vitest";
import { lastNotifiedLabel, quietHoursToTurnOn, toggleQuietDay, weekdayName } from "../PushSettings";

describe("quiet hours", () => {
    it("turns on with what was kept, on this device's clock, else a usual night every day", () => {
        expect(quietHoursToTurnOn(undefined, "Asia/Kuwait")).toEqual({
            start: "22:00",
            end: "07:00",
            timeZone: "Asia/Kuwait",
        });
        const kept = { start: "23:30", end: "06:30", timeZone: "Europe/Paris", days: [0, 1] };
        expect(quietHoursToTurnOn(kept, "Asia/Kuwait")).toEqual({ ...kept, timeZone: "Asia/Kuwait" });
    });

    it("takes days on and off, and never the last one", () => {
        expect(toggleQuietDay(undefined, 5)).toEqual([0, 1, 2, 3, 4, 6]);
        expect(toggleQuietDay([0, 1, 2, 3, 4, 6], 5)).toBeUndefined();
        expect(toggleQuietDay([1], 1)).toEqual([1]);
    });

    it("names the days from Sunday in the player's language", () => {
        expect([0, 1, 6].map((day) => weekdayName(day, "en-US", "long"))).toEqual(["Sunday", "Monday", "Saturday"]);
        expect(weekdayName(0, "en-US", "narrow")).toBe("S");
    });
});

describe("when a device last got a notification", () => {
    const now = Date.parse("2026-10-25T20:00:00Z");
    const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

    it.each([
        [10, "now"],
        [5 * 60, "5 minutes ago"],
        [2 * 3600, "2 hours ago"],
        [26 * 3600, "yesterday"],
        [3 * 86400, "3 days ago"],
    ])("%i seconds ago reads %s", (seconds, label) => {
        expect(lastNotifiedLabel(ago(seconds), now, "en-US")).toBe(label);
    });
});
