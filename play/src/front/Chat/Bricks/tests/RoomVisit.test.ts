import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    getRoomId: vi.fn<() => string | null>(),
    listRoomVisits: vi.fn<(roomUrl: string) => Promise<unknown>>(),
    getRoomVisitSetup: vi.fn<(id: string, roomUrl: string) => Promise<unknown>>(),
    saveRoomVisitSetup: vi.fn<(id: string, roomUrl: string, setup: unknown) => Promise<unknown>>(),
    startRoomVisit: vi.fn<(id: string, roomUrl: string) => Promise<unknown>>(),
    endRoomVisit: vi.fn<(id: string) => Promise<unknown>>(),
    answerRoomVisit: vi.fn<(id: string, roomUrl: string, yes: boolean, version: string) => Promise<unknown>>(),
    cancelRoomVisitAsk: vi.fn<(id: string, roomUrl: string) => Promise<unknown>>(),
    tellBrickChanged: vi.fn<(id: string) => Promise<void>>(),
    draftRoomVisitText: vi.fn<(id: string, roomUrl: string) => Promise<unknown>>(),
    syncVisitingBrick: vi.fn<(position?: unknown, options?: unknown) => Promise<boolean | undefined>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));

import { askAgainTime, awayGroups, parseRoomVisits, rowState, visitingFrom } from "../RoomVisit/RoomVisit";
import {
    answerRoomVisit,
    bringRoomBrick,
    cancelRoomVisitAsk,
    draftVisitText,
    loadRoomVisits,
    roomVisitsStore,
    saveVisitSetup,
} from "../RoomVisit/RoomVisitStore";

const ROOM = "http://play.test/@/food/hall/lobby";
const hala = {
    id: "home-1",
    name: "Hala",
    look: "male1",
    home: { universe: "Mishmish Bakery", room: "Counter" },
    atHome: false,
    settings: { homeInstructions: false, orders: "nobody" },
    permit: null,
    visit: null,
};
const answer = (brick: Record<string, unknown> = {}) => ({
    place: { name: "Food Hall", takesVisits: true },
    bricks: [{ ...hala, ...brick }],
    hosting: null,
});

describe("what the Bricks page shows about a room's Brick visiting", () => {
    it("reads Orbit's answer, and nothing from anything else", () => {
        expect(parseRoomVisits(answer())).toEqual(answer());
        for (const other of [null, "no", {}, { bricks: "none" }]) expect(parseRoomVisits(other)).toBeUndefined();
    });

    it("lists a Brick under its home's name, and at home only while it is out walking with the person", () => {
        expect(awayGroups(parseRoomVisits(answer()))).toMatchObject([
            { universe: "Mishmish Bakery", bricks: [{ name: "Hala" }] },
        ]);
        expect(awayGroups(parseRoomVisits(answer({ atHome: true })))).toEqual([]);
        const out = { atHome: true, visit: { mine: true, by: "Sara", place: "Food Hall", here: false } };
        expect(awayGroups(parseRoomVisits(answer(out)))).toHaveLength(1);
    });

    it("says where each one stands", () => {
        const state = (brick: Record<string, unknown>, takesVisits = true) =>
            rowState(parseRoomVisits(answer(brick))!.bricks[0], { name: "Food Hall", takesVisits });
        expect(state({})).toBe("bring");
        expect(state({ permit: "yes" })).toBe("bring");
        expect(state({ permit: "asked" })).toBe("asked");
        expect(state({ permit: "no" })).toBe("no");
        expect(state({ permit: "home" })).toBe("home");
        const mine = { mine: true, by: "Sara", place: "Food Hall" };
        expect(state({ visit: { ...mine, here: true } })).toBe("end");
        // Walking with them in a world that has not said yes, or back at home: not "visiting" here
        expect(state({ visit: { ...mine, here: false } })).toBe("away");
        expect(state({ visit: { ...mine, here: false }, permit: "asked" })).toBe("asked");
        expect(state({ visit: { ...mine, here: false }, atHome: true })).toBe("away");
        expect(state({ visit: { mine: false, by: "Sara", place: null, here: false } })).toBe("out");
        expect(state({}, false)).toBe("closed");
    });

    it("reads where a visiting Brick is from off its player", () => {
        expect(visitingFrom(["bot", "visiting:Sara", "visiting-from:Mishmish Bakery"])).toBe("Mishmish Bakery");
        expect(visitingFrom(["bot", "visiting:Sara"])).toBeUndefined();
    });
});

describe("bringing a room's Brick, and answering one", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        api.getRoomId.mockReturnValue(ROOM);
        api.listRoomVisits.mockResolvedValue(answer());
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("keeps the list, and shows nothing when Orbit can't say", async () => {
        await loadRoomVisits();
        expect(get(roomVisitsStore)?.bricks).toHaveLength(1);
        api.listRoomVisits.mockRejectedValue(Object.assign(new Error("no"), { status: 401 }));
        await loadRoomVisits();
        expect(get(roomVisitsStore)).toBeUndefined();
    });

    it("only asks where the world has not said yes, and puts nothing on the map", async () => {
        api.startRoomVisit.mockResolvedValue({ state: "asked", place: "Food Hall" });
        expect(await bringRoomBrick("home-1", ROOM)).toEqual({ result: "asked" });
        expect(api.syncVisitingBrick).not.toHaveBeenCalled();
    });

    it("puts it on the map after a yes, and says why when it cannot come", async () => {
        api.startRoomVisit.mockResolvedValue({ state: "visiting", place: "Food Hall" });
        api.syncVisitingBrick.mockResolvedValue(true);
        expect(await bringRoomBrick("home-1", ROOM)).toEqual({ result: "visiting" });
        api.syncVisitingBrick.mockResolvedValue(false);
        expect(await bringRoomBrick("home-1", ROOM)).toEqual({ result: "not_yet" });
        api.startRoomVisit.mockRejectedValue(Object.assign(new Error("no"), { status: 409, reason: "out" }));
        expect(await bringRoomBrick("home-1", ROOM)).toEqual({ result: "out" });
        const retryAt = "2026-12-24T10:00:00.000Z";
        api.startRoomVisit.mockRejectedValue(Object.assign(new Error("no"), { status: 429, reason: "wait", retryAt }));
        expect(await bringRoomBrick("home-1", ROOM)).toEqual({ result: "wait", retryAt });
    });

    it("says a host's answer for this room, takes a sent-home Brick off at once, and reads the list again", async () => {
        api.answerRoomVisit.mockResolvedValue({ state: "no" });
        expect(await answerRoomVisit("record-1", ROOM, false, "v1")).toBe("done");
        expect(api.answerRoomVisit).toHaveBeenCalledWith("record-1", ROOM, false, "v1");
        expect(api.tellBrickChanged).toHaveBeenCalledWith("record-1");
        expect(api.listRoomVisits).toHaveBeenCalled();
        api.answerRoomVisit.mockRejectedValue(Object.assign(new Error("no"), { status: 409, reason: "changed" }));
        expect(await answerRoomVisit("record-1", ROOM, true, "v1")).toBe("changed");
        api.answerRoomVisit.mockRejectedValue(new Error("gone"));
        expect(await answerRoomVisit("record-1", ROOM, true, "v1")).toBe("failed");
    });

    it("saves for the room the list was read for, has a standing Brick read again, and takes an ask back", async () => {
        api.getRoomId.mockReturnValue("http://play.test/@/other/hall/lobby");
        api.saveRoomVisitSetup.mockResolvedValue({ recordId: "record-1", asked: true });
        const setup = { text: "We bake.", homeInstructions: false, orders: "nobody" as const };
        expect(await saveVisitSetup("home-1", ROOM, setup)).toEqual({ asked: true });
        expect(api.saveRoomVisitSetup).toHaveBeenCalledWith("home-1", ROOM, setup);
        expect(api.tellBrickChanged).toHaveBeenCalledWith("record-1");
        expect(await cancelRoomVisitAsk("home-1", ROOM)).toBe(true);
        expect(api.cancelRoomVisitAsk).toHaveBeenCalledWith("home-1", ROOM);
    });

    it("gives back a draft, or why there is none", async () => {
        api.draftRoomVisitText.mockResolvedValue({ text: "We bake." });
        expect(await draftVisitText("home-1", ROOM)).toEqual({ text: "We bake." });
        const refused = (status: number) => Object.assign(new Error("no"), { status });
        api.draftRoomVisitText.mockRejectedValueOnce(refused(402));
        expect(await draftVisitText("home-1", ROOM)).toEqual({ problem: "limit" });
        api.draftRoomVisitText.mockRejectedValueOnce(refused(409));
        expect(await draftVisitText("home-1", ROOM)).toEqual({ problem: "nothing" });
        api.draftRoomVisitText.mockRejectedValueOnce(refused(502));
        expect(await draftVisitText("home-1", ROOM)).toEqual({ problem: "failed" });
    });
});

describe("when a place may be asked again", () => {
    const now = new Date(2026, 11, 23, 10, 0);

    it("says the hour for today, and the day and date for later, as a wait can be a week or more", () => {
        expect(askAgainTime(new Date(2026, 11, 23, 18, 0).toISOString(), "en-US", now)).not.toContain("Dec");
        expect(askAgainTime(new Date(2026, 11, 30, 10, 0).toISOString(), "en-US", now)).toContain("Dec 30");
    });
});
