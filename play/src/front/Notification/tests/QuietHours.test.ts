import { describe, expect, it } from "vitest";
import { ASKED_TIME_KEY, inQuietHours, isAskedTimeMessage } from "../QuietHours";

// 2026-10-25 is a Sunday
const kuwait = (time: string) => new Date(`2026-10-25T${time}:00+03:00`);
const night = { start: "22:00", end: "07:00", timeZone: "Asia/Kuwait" };

describe("quiet hours in the open window", () => {
    it("cover the night across midnight in their own time zone", () => {
        expect(inQuietHours(night, kuwait("23:30"))).toBe(true);
        expect(inQuietHours(night, kuwait("06:59"))).toBe(true);
        expect(inQuietHours(night, kuwait("07:00"))).toBe(false);
        expect(inQuietHours(null, kuwait("03:00"))).toBe(false);
    });

    it("hold only on the chosen days, a night belonging to the day it starts", () => {
        const saturdayNight = { ...night, days: [6] };
        expect(inQuietHours(saturdayNight, kuwait("06:00"))).toBe(true);
        expect(inQuietHours(saturdayNight, kuwait("23:30"))).toBe(false);
        expect(inQuietHours({ ...night, days: [0] }, kuwait("23:30"))).toBe(true);
    });

    it("hold nothing back for a time zone this browser does not know", () => {
        expect(inQuietHours({ ...night, timeZone: "Mars/Olympus" }, kuwait("23:30"))).toBe(false);
    });

    it("believe a reminder's mark only from one of our own bots", () => {
        const content = { [ASKED_TIME_KEY]: true };
        expect(isAskedTimeMessage(content, "@bot_nova:chat", "@khalid:chat")).toBe(true);
        expect(isAskedTimeMessage(content, "@sara:chat", "@khalid:chat")).toBe(false);
        expect(isAskedTimeMessage(content, "@bot_nova:elsewhere", "@khalid:chat")).toBe(false);
        expect(isAskedTimeMessage({}, "@bot_nova:chat", "@khalid:chat")).toBe(false);
    });
});
