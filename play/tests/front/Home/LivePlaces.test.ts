import { describe, expect, it, vi } from "vitest";
import type { LivePlace } from "../../../src/front/Home/LivePlaces";
import { placeWindows, withRoomOnScreen } from "../../../src/front/Home/LivePlaces";

vi.mock("../../../src/front/Chat/Components/UserList/PersonNavigation", () => ({}));
vi.mock("../../../src/front/Chat/Components/Room/DirectChat/PartnerActions", () => ({}));
vi.mock("../../../src/front/Chat/Stores/ProfileMemory", () => ({ profileMemory: () => new Map() }));
vi.mock("../../../src/front/external-modules/bots/services/BotApiService", () => ({ botApiService: {} }));
vi.mock("../../../src/front/Stores/ExploreStore", async () => {
    const { readable } = await import("svelte/store");
    return { exploreStore: readable({}) };
});
vi.mock("../../../src/front/Stores/WhoIsHereStore", async () => {
    const { readable } = await import("svelte/store");
    return { whoIsHereStore: readable({}), usersByRoomStore: readable(undefined) };
});
vi.mock("../../../src/front/Home/HomePlace", async () => {
    const { readable } = await import("svelte/store");
    return { homePlaceStore: readable(undefined) };
});

const url = (room: string) => `https://play.test/@/olive/main/${room}`;
const place = (room: string, count: number): LivePlace => ({ url: url(room), name: room, count, people: [] });

describe("withRoomOnScreen", () => {
    it("counts the room on screen as it is here, not as it was when last read", () => {
        const here = { roomUrl: url("hall"), roomName: "hall", here: { count: 4, people: 3, bots: 1, faces: [] } };
        const [hall, shed] = withRoomOnScreen([place("hall", 9), place("shed", 2)], here, false);
        expect(hall).toMatchObject({ count: 3, bricks: 1, you: true });
        expect(shed).toMatchObject({ name: "shed", count: 2 });
    });

    it("does not count someone who only looks in", () => {
        const here = { roomUrl: url("hall"), roomName: "hall", here: undefined };
        expect(withRoomOnScreen([], here, true)).toEqual([]);
        expect(withRoomOnScreen([], here, false)).toMatchObject([{ name: "hall", count: 1, you: true }]);
    });

    it("counts for someone who looks in whoever Orbit counts there, listed or not", () => {
        const here = { roomUrl: url("hall"), roomName: "hall", here: { count: 1, people: 1, bots: 0, faces: [] } };
        expect(withRoomOnScreen([place("hall", 3)], here, true)).toMatchObject([{ name: "hall", count: 3 }]);
    });

    it("leaves out places with nobody in them", () => {
        const nowhere = { roomUrl: undefined, roomName: undefined, here: undefined };
        expect(withRoomOnScreen([place("hall", 0), place("shed", 1)], nowhere, true).map(({ name }) => name)).toEqual([
            "shed",
        ]);
    });
});

describe("placeWindows", () => {
    it("shows your place first, then the fullest, then the quiet ones you know, each once", () => {
        const windows = placeWindows({
            mine: { url: url("desk"), name: "desk" },
            live: [place("shed", 1), place("hall", 5)],
            known: [place("hall", 0), place("garden", 0), place("desk", 0)],
        });
        expect(windows.map(({ name, count, mine }) => [name, count, mine])).toEqual([
            ["desk", 0, true],
            ["hall", 5, false],
            ["shed", 1, false],
            ["garden", 0, false],
        ]);
    });

    it("shows eight at most", () => {
        const live = Array.from({ length: 20 }, (_, at) => place(`room-${at}`, at + 1));
        expect(placeWindows({ mine: undefined, live, known: [] })).toHaveLength(8);
    });
});
