import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { AreaData, LivekitRoomPropertyData } from "@workadventure/map-editor";
import { resolveMeetingAreaName } from "../../../Chat/Components/TopRow/TopRowSummary";
import { mapAreasChangedStore, setInsideMeetingRoom } from "../../../Stores/MeetingRoomLinksStore";
import LinkedRoomNote from "../../EmbedScreens/LinkedRoomNote.svelte";
import { linkedRooms, meetingRooms, roomNameToTalkWith } from "../meetingLinks";
import LivekitRoomPropertyEditor from "../PropertyEditor/LivekitRoomPropertyEditor.svelte";

const areas = new Map<string, AreaData>();

vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        tryGetCurrentGameScene: () => ({
            getGameMap: () => ({ getGameMapAreas: () => ({ getAreas: () => areas }) }),
        }),
    },
}));
vi.mock("../../../Stores/UserInputStore", async () => {
    const { writable } = await import("svelte/store");
    return { inputFormFocusStore: writable(false) };
});
vi.mock("svelte-modals", () => ({ openModal: vi.fn() }));
vi.mock("../PropertyEditor/LivekitRoomConfigEditor.svelte", () => ({ default: {} }));
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const { loadLocale } = await import("../../../../i18n/i18n-util.sync");
    const { i18nObject } = await import("../../../../i18n/i18n-util");
    loadLocale("en-US");
    const LL = readable(i18nObject("en-US"));
    return { LL, default: LL, locale: readable("en-US") };
});

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const ID_C = "33333333-3333-4333-8333-333333333333";

function room(areaId: string, name: string, id: string, roomName = "", extra: unknown[] = []): LivekitRoomPropertyData {
    const property = { id, type: "livekitRoomProperty", roomName } as LivekitRoomPropertyData;
    areas.set(areaId, { id: areaId, name, properties: [property, ...extra] } as unknown as AreaData);
    return property;
}

const rooms = () => meetingRooms(areas.values());
const names = (property: LivekitRoomPropertyData) => linkedRooms(rooms(), property).map((other) => other.name);
const staffOnly = { id: "r", type: "restrictedRightsPropertyData", readTags: ["staff"], writeTags: [] };

afterEach(() => areas.clear());

describe("linked meeting rooms", () => {
    it("reads rooms that already share a Room Name as linked, capitals and spaces apart", () => {
        const desk = room("a", "Front desk", ID_A, "Front Desk");
        room("b", "Workshop", ID_B, "front-desk");
        room("c", "Library", ID_C);
        expect(names(desk)).toEqual(["Workshop"]);
    });

    it("links by taking the other room's name, and unlinks from either side", () => {
        const desk = room("a", "Front desk", ID_A);
        const workshop = room("b", "Workshop", ID_B);
        const newName = () => ID_C;

        desk.roomName = roomNameToTalkWith(rooms(), desk, "b", newName);
        expect(names(desk)).toEqual(["Workshop"]);
        expect(names(workshop)).toEqual(["Front desk"]);

        // From the side that was picked: its own id is what links them, so it takes a new name.
        workshop.roomName = roomNameToTalkWith(rooms(), workshop, "", newName);
        expect(workshop.roomName).toBe(ID_C);
        expect(names(workshop)).toEqual([]);
        expect(names(desk)).toEqual([]);

        desk.roomName = roomNameToTalkWith(rooms(), desk, "b", newName);
        desk.roomName = roomNameToTalkWith(rooms(), desk, "", newName);
        expect(desk.roomName).toBe("");
        expect(names(workshop)).toEqual([]);
    });

    it("never shows a made-up name as the meeting's name", () => {
        expect(resolveMeetingAreaName("", ID_C, "Meeting")).toBe("Meeting");
        expect(resolveMeetingAreaName("", "standup", "Meeting")).toBe("standup");
    });
});

describe("the Talks with list", () => {
    let target: HTMLElement;
    let editor: LivekitRoomPropertyEditor | undefined;

    afterEach(() => {
        editor?.$destroy();
        target.remove();
    });

    async function open(property: LivekitRoomPropertyData) {
        target = document.createElement("div");
        document.body.appendChild(target);
        editor = new LivekitRoomPropertyEditor({
            target,
            props: { property, hasHighlightProperty: true, shouldDisableDisableChatButton: false },
        });
        await tick();
        return editor;
    }

    const select = () => target.querySelector<HTMLSelectElement>('[data-testid="talksWith"]') as HTMLSelectElement;
    const byId = (id: string) => target.querySelector(`[data-testid="${id}"]`)?.textContent?.trim();

    async function choose(value: string) {
        select().value = value;
        select().dispatchEvent(new Event("change"));
        await tick();
    }

    it("lists the other meeting rooms, saves the link and says who hears whom", async () => {
        const desk = room("a", "Front desk", ID_A);
        room("b", "Workshop", ID_B);
        const opened = await open(desk);
        let changes = 0;
        opened.$on("change", () => changes++);

        expect([...select().options].map((option) => option.label)).toEqual(["Only this area", "Workshop"]);
        expect(byId("talksWith-help")).toBeUndefined();

        await choose("b");
        expect(changes).toBe(1);
        expect(desk.roomName).toBe(ID_B);
        expect(select().value).toBe("b");
        expect(byId("talksWith-help")).toBe("People here and in Workshop hear and see each other.");
        expect(byId("talksWith-warning")).toBeUndefined();
    });

    it("warns when an open room is linked to a private one", async () => {
        const desk = room("a", "Front desk", ID_A);
        room("b", "Workshop", ID_B, "", [staffOnly]);
        await open(desk);
        await choose("b");
        expect(byId("talksWith-warning")).toBe(
            "Anyone in Front desk can hear and see the people in Workshop, which not everyone can enter."
        );
    });

    it("does not warn when both rooms are private", async () => {
        const desk = room("a", "Front desk", ID_A, "staff", [staffOnly]);
        room("b", "Workshop", ID_B, "staff", [{ id: "l", type: "lockableAreaPropertyData", allowedTags: [] }]);
        await open(desk);
        expect(select().value).toBe("b");
        expect(byId("talksWith-warning")).toBeUndefined();
    });
});

describe("the note for the people inside a linked room", () => {
    it("names the other room, follows a link made while they stand there, and goes when they leave", async () => {
        const desk = room("a", "Front desk", ID_A, "desk");
        const workshop = room("b", "Workshop", ID_B);
        const target = document.createElement("div");
        document.body.appendChild(target);
        const note = new LinkedRoomNote({ target });
        const text = () => target.querySelector('[data-testid="linked-room-note"]')?.textContent?.trim();

        setInsideMeetingRoom(desk.id, true);
        await tick();
        expect(text()).toBeUndefined();

        // A builder links the other room to this one while we are inside.
        workshop.roomName = "desk";
        mapAreasChangedStore.update((changes) => changes + 1);
        await tick();
        expect(text()).toBe("Talks with Workshop");

        setInsideMeetingRoom(desk.id, false);
        await tick();
        expect(text()).toBeUndefined();
        note.$destroy();
        target.remove();
    });
});
