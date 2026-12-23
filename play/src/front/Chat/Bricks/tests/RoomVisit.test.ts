import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    getRoomId: vi.fn<() => string | null>(),
    listRoomVisits: vi.fn<(roomUrl: string) => Promise<unknown>>(),
    getRoomVisitSetup: vi.fn<(id: string, roomUrl: string) => Promise<unknown>>(),
    saveRoomVisitSetup: vi.fn<(id: string, roomUrl: string, setup: unknown) => Promise<unknown>>(),
    startRoomVisit: vi.fn<(id: string, roomUrl: string) => Promise<unknown>>(),
    endRoomVisit: vi.fn<(id: string) => Promise<unknown>>(),
    answerRoomVisit: vi.fn<(id: string, roomUrl: string, yes: boolean) => Promise<unknown>>(),
    draftRoomVisitText: vi.fn<(id: string) => Promise<unknown>>(),
    syncVisitingBrick: vi.fn<(position?: unknown, options?: unknown) => Promise<boolean | undefined>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));

import { awayGroups, parseRoomVisits, rowState, visitingFrom } from "../RoomVisit/RoomVisit";
import {
    answerRoomVisit,
    bringRoomBrick,
    draftVisitText,
    loadRoomVisits,
    roomVisitsStore,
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

    it("lists a Brick under its home's name, and never at home", () => {
        expect(awayGroups(parseRoomVisits(answer()))).toMatchObject([
            { universe: "Mishmish Bakery", bricks: [{ name: "Hala" }] },
        ]);
        expect(awayGroups(parseRoomVisits(answer({ atHome: true })))).toEqual([]);
    });

    it("says where each one stands", () => {
        const state = (brick: Record<string, unknown>, takesVisits = true) =>
            rowState(parseRoomVisits(answer(brick))!.bricks[0], { name: "Food Hall", takesVisits });
        expect(state({})).toBe("bring");
        expect(state({ permit: "yes" })).toBe("bring");
        expect(state({ permit: "asked" })).toBe("asked");
        expect(state({ permit: "no" })).toBe("no");
        expect(state({ permit: "home" })).toBe("home");
        expect(state({ visit: { mine: true, by: "Sara", place: "Food Hall" } })).toBe("end");
        expect(state({ visit: { mine: false, by: "Sara", place: null } })).toBe("out");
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
        expect(await bringRoomBrick("home-1")).toBe("asked");
        expect(api.syncVisitingBrick).not.toHaveBeenCalled();
    });

    it("puts it on the map after a yes, and says why when it cannot come", async () => {
        api.startRoomVisit.mockResolvedValue({ state: "visiting", place: "Food Hall" });
        api.syncVisitingBrick.mockResolvedValue(true);
        expect(await bringRoomBrick("home-1")).toBe("visiting");
        api.syncVisitingBrick.mockResolvedValue(false);
        expect(await bringRoomBrick("home-1")).toBe("not_yet");
        api.startRoomVisit.mockRejectedValue(Object.assign(new Error("no"), { status: 409, reason: "out" }));
        expect(await bringRoomBrick("home-1")).toBe("out");
    });

    it("says a host's answer for this room, and reads the list again", async () => {
        api.answerRoomVisit.mockResolvedValue({ state: "no" });
        expect(await answerRoomVisit("record-1", false)).toBe(true);
        expect(api.answerRoomVisit).toHaveBeenCalledWith("record-1", ROOM, false);
        expect(api.listRoomVisits).toHaveBeenCalled();
        api.answerRoomVisit.mockRejectedValue(new Error("gone"));
        expect(await answerRoomVisit("record-1", true)).toBe(false);
    });

    it("gives back a draft, or why there is none", async () => {
        api.draftRoomVisitText.mockResolvedValue({ text: "We bake." });
        expect(await draftVisitText("home-1")).toEqual({ text: "We bake." });
        const refused = (status: number) => Object.assign(new Error("no"), { status });
        api.draftRoomVisitText.mockRejectedValueOnce(refused(402));
        expect(await draftVisitText("home-1")).toEqual({ problem: "limit" });
        api.draftRoomVisitText.mockRejectedValueOnce(refused(409));
        expect(await draftVisitText("home-1")).toEqual({ problem: "nothing" });
        api.draftRoomVisitText.mockRejectedValueOnce(refused(502));
        expect(await draftVisitText("home-1")).toEqual({ problem: "failed" });
    });
});
