import { describe, expect, it } from "vitest";
import type { AreaData } from "@workadventure/map-editor";
import { areaSpaceName } from "@workadventure/shared-utils/src/Space/areaSpaceName";
import {
    attendeeCameraAreaSpaces,
    listenOnlyAreaSpaces,
    refusedAreaSpaces,
    stageAreaSpaces,
} from "../src/Services/AreaSpaceRights";

const ROOM = "http://play.example.com/@/acme/office/lobby";

type Property = AreaData["properties"][number];

function area(id: string, properties: Property[]): AreaData {
    return { id, name: id, x: 0, y: 0, width: 32, height: 32, visible: true, properties } as AreaData;
}

const onlyStaff: Property = {
    id: "r",
    type: "restrictedRightsPropertyData",
    readTags: ["staff"],
    writeTags: [],
} as Property;
const meeting = (name: string): Property =>
    ({
        id: `lk-${name}`,
        type: "livekitRoomProperty",
        roomName: name,
        livekitRoomConfig: { startWithAudioMuted: false, startWithVideoMuted: false },
    } as Property);
const stage = (name: string): Property =>
    ({ id: `sp-${name}`, type: "speakerMegaphone", name, chatEnabled: false } as Property);
const audienceOf = (stageAreaId: string): Property =>
    ({
        id: `li-${stageAreaId}`,
        type: "listenerMegaphone",
        speakerZoneName: stageAreaId,
        chatEnabled: false,
    } as Property);

const player = { tags: [] as string[], uuid: "user-1", canEdit: false };
const wam = (...areas: AreaData[]) => ({ areas: Object.fromEntries(areas.map((a) => [a.id, a])) });
const room = (name: string) => areaSpaceName(name, ROOM);

describe("refusedAreaSpaces", () => {
    it("does not shut anybody out of an area whose role limit lists no role yet", () => {
        const noRoles = { id: "r", type: "restrictedRightsPropertyData", readTags: [], writeTags: [] } as Property;
        const refused = refusedAreaSpaces(wam(area("a1", [meeting("Board"), noRoles])), ROOM, player);
        expect(refused).toEqual([]);
    });

    it("refuses the meeting room of an area limited to a role the player does not have", () => {
        const refused = refusedAreaSpaces(wam(area("a1", [meeting("Board"), onlyStaff])), ROOM, player);
        expect(refused).toEqual([room("Board")]);
    });

    it("lets in a player who has the role", () => {
        const refused = refusedAreaSpaces(wam(area("a1", [meeting("Board"), onlyStaff])), ROOM, {
            ...player,
            tags: ["staff"],
        });
        expect(refused).toEqual([]);
    });

    it("lets in a player with the role as a write tag, too", () => {
        const writeOnly = {
            id: "r",
            type: "restrictedRightsPropertyData",
            readTags: [],
            writeTags: ["staff"],
        } as Property;
        expect(
            refusedAreaSpaces(wam(area("a1", [meeting("Board"), writeOnly])), ROOM, { ...player, tags: ["staff"] })
        ).toEqual([]);
    });

    it("still refuses when an older map file has no writeTags field", () => {
        const oldRights = { id: "r", type: "restrictedRightsPropertyData", readTags: ["staff"] } as unknown as Property;
        expect(refusedAreaSpaces(wam(area("a1", [meeting("Board"), oldRights])), ROOM, player)).toEqual([
            room("Board"),
        ]);
    });

    it("never refuses an open area", () => {
        expect(refusedAreaSpaces(wam(area("a1", [meeting("Cafe")])), ROOM, player)).toEqual([]);
    });

    it("never refuses a player who may edit the room, or a bot", () => {
        const map = wam(area("a1", [meeting("Board"), onlyStaff]));
        expect(refusedAreaSpaces(map, ROOM, { ...player, canEdit: true })).toEqual([]);
        expect(refusedAreaSpaces(map, ROOM, { ...player, tags: ["bot"] })).toEqual([]);
        expect(refusedAreaSpaces(map, ROOM, { ...player, uuid: "bot-12" })).toEqual([]);
    });

    it("holds a voice bot to the same roles as a player, so it joins only the meeting rooms a player with its roles could", () => {
        const map = wam(area("a1", [meeting("Board"), onlyStaff]), area("a2", [meeting("Cafe")]));
        const voiceBot = { ...player, tags: ["bot", "voice-bot"], uuid: "bot-12" };
        expect(refusedAreaSpaces(map, ROOM, voiceBot)).toEqual([room("Board")]);
        // A bot that was given the role would be let in like a player with it
        expect(refusedAreaSpaces(map, ROOM, { ...voiceBot, tags: [...voiceBot.tags, "staff"] })).toEqual([]);
        // The tag alone makes nobody a voice bot
        expect(refusedAreaSpaces(map, ROOM, { ...player, tags: ["voice-bot"] })).toEqual([room("Board")]);
        // Other bots are untouched
        expect(refusedAreaSpaces(map, ROOM, { ...player, tags: ["bot"], uuid: "bot-13" })).toEqual([]);
    });

    it("refuses a closed stage, and the audience that names it, when no other area carries the name", () => {
        const map = wam(
            area("stage1", [stage("Keynote"), onlyStaff]),
            area("crowd", [audienceOf("stage1"), onlyStaff])
        );
        expect(refusedAreaSpaces(map, ROOM, player)).toEqual([room("Keynote")]);
    });

    it("lets a player into a stage's space through an open audience area", () => {
        const map = wam(area("stage1", [stage("Keynote"), onlyStaff]), area("crowd", [audienceOf("stage1")]));
        expect(refusedAreaSpaces(map, ROOM, player)).toEqual([]);
    });

    it("refuses nothing when the map has no areas or cannot be read", () => {
        expect(refusedAreaSpaces(wam(), ROOM, player)).toEqual([]);
        expect(refusedAreaSpaces(undefined, ROOM, player)).toEqual([]);
    });

    it("reads the rule from the current map: a rule added later refuses, a rule removed lets in", () => {
        const open = wam(area("a1", [meeting("Board")]));
        const closed = wam(area("a1", [meeting("Board"), onlyStaff]));
        expect(refusedAreaSpaces(open, ROOM, player)).toEqual([]);
        expect(refusedAreaSpaces(closed, ROOM, player)).toEqual([room("Board")]);
        expect(refusedAreaSpaces(open, ROOM, player)).toEqual([]);
    });

    it("uses a meeting room's id when it has no name", () => {
        const refused = refusedAreaSpaces(
            wam(area("a1", [{ ...meeting(""), id: "lk-1" } as Property, onlyStaff])),
            ROOM,
            player
        );
        expect(refused).toEqual([room("lk-1")]);
    });
});

describe("settings switched off in the editor", () => {
    const off = (property: Property): Property => ({ ...property, disabled: true } as Property);

    it("ignores a role limit that is switched off", () => {
        const refused = refusedAreaSpaces(wam(area("a1", [meeting("Board"), off(onlyStaff)])), ROOM, player);
        expect(refused).toEqual([]);
    });

    it("still applies a role limit that has the flag set to false", () => {
        const limit = { ...onlyStaff, disabled: false } as Property;
        expect(refusedAreaSpaces(wam(area("a1", [meeting("Board"), limit])), ROOM, player)).toEqual([room("Board")]);
    });

    it("does not refuse the space of a meeting room that is switched off", () => {
        const refused = refusedAreaSpaces(wam(area("a1", [off(meeting("Board")), onlyStaff])), ROOM, player);
        expect(refused).toEqual([]);
    });

    it("does not refuse a stage that is switched off, nor the audience that names it", () => {
        const map = wam(
            area("stage1", [off(stage("Keynote")), onlyStaff]),
            area("aud1", [audienceOf("stage1"), onlyStaff])
        );
        expect(refusedAreaSpaces(map, ROOM, player)).toEqual([]);
    });

    it("does not tie an audience to a stage that is switched off", () => {
        const map = wam(area("stage1", [off(stage("Keynote"))]), area("aud1", [audienceOf("stage1"), onlyStaff]));
        expect(refusedAreaSpaces(map, ROOM, player)).toEqual([]);
    });

    it("lists no listen-only stage for a stage that is switched off", () => {
        const map = wam(area("stage1", [off(stage("Keynote")), onlyStaff]));
        expect(listenOnlyAreaSpaces(map, ROOM, player)).toEqual([]);
    });

    it("lists no listen-only stage when its role limit is switched off", () => {
        const map = wam(area("stage1", [stage("Keynote"), off(onlyStaff)]));
        expect(listenOnlyAreaSpaces(map, ROOM, player)).toEqual([]);
    });
});

describe("listenOnlyAreaSpaces", () => {
    it("lists a stage whose speaker area is closed to the player, even when the audience is open", () => {
        const map = wam(area("stage1", [stage("Keynote"), onlyStaff]), area("crowd", [audienceOf("stage1")]));
        expect(listenOnlyAreaSpaces(map, ROOM, player)).toEqual([room("Keynote")]);
    });

    it("lists nothing for a player who has the role", () => {
        const map = wam(area("stage1", [stage("Keynote"), onlyStaff]));
        expect(listenOnlyAreaSpaces(map, ROOM, { ...player, tags: ["staff"] })).toEqual([]);
    });

    it("lists nothing for an open stage or a meeting room", () => {
        const map = wam(area("stage1", [stage("Keynote")]), area("a1", [meeting("Board"), onlyStaff]));
        expect(listenOnlyAreaSpaces(map, ROOM, player)).toEqual([]);
    });

    it("lists nothing when another open area carries the same stage name", () => {
        const map = wam(area("stage1", [stage("Keynote"), onlyStaff]), area("stage2", [stage("Keynote")]));
        expect(listenOnlyAreaSpaces(map, ROOM, player)).toEqual([]);
    });

    it("never limits editors, bots or admins, and copes with an unreadable map", () => {
        const map = wam(area("stage1", [stage("Keynote"), onlyStaff]));
        expect(listenOnlyAreaSpaces(map, ROOM, { ...player, canEdit: true })).toEqual([]);
        expect(listenOnlyAreaSpaces(map, ROOM, { ...player, tags: ["bot"] })).toEqual([]);
        expect(listenOnlyAreaSpaces(map, ROOM, { ...player, tags: ["admin"] })).toEqual([]);
        expect(listenOnlyAreaSpaces(undefined, ROOM, player)).toEqual([]);
    });

    it("lets whoever has the Edit maps permission host a stage, whatever their tags", () => {
        const map = wam(area("stage1", [stage("Keynote"), onlyStaff]));
        expect(listenOnlyAreaSpaces(map, ROOM, { ...player, permissions: 2 ** 7 })).toEqual([]);
        expect(listenOnlyAreaSpaces(map, ROOM, { ...player, tags: ["admin"], permissions: 0 })).toEqual([
            room("Keynote"),
        ]);
    });
});

describe("attendeeCameraAreaSpaces (#1623)", () => {
    const seeing = (name: string, extra: Record<string, unknown> = {}): Property =>
        ({ ...stage(name), id: `sp-see-${name}`, seeAttendees: true, ...extra } as Property);

    it("lists only the Stages that see the audience's cameras", () => {
        const map = wam(area("keynote", [seeing("Keynote")]), area("panel", [stage("Panel")]));
        expect(attendeeCameraAreaSpaces(map, ROOM)).toEqual([room("Keynote")]);
    });

    it("leaves out a Stage that is switched off in the editor, or that has no name yet", () => {
        const map = wam(
            area("off", [seeing("Off", { disabled: true })]),
            area("unnamed", [{ ...seeing("x"), name: undefined } as unknown as Property])
        );
        expect(attendeeCameraAreaSpaces(map, ROOM)).toEqual([]);
    });

    it("lists nothing when the map is not known", () => {
        expect(attendeeCameraAreaSpaces(undefined, ROOM)).toEqual([]);
    });
});

describe("stageAreaSpaces", () => {
    it("lists the stages whose audience this user may walk into", () => {
        const map = wam(
            area("keynote", [stage("Keynote")]),
            area("seats", [audienceOf("keynote")]),
            area("board", [stage("Board")]),
            area("boardSeats", [audienceOf("board"), onlyStaff])
        );
        expect(stageAreaSpaces(map, ROOM, player)).toEqual([room("Keynote")]);
        expect(stageAreaSpaces(map, ROOM, { ...player, tags: ["staff"] })).toEqual([room("Keynote"), room("Board")]);
        expect(stageAreaSpaces(map, ROOM, { ...player, canEdit: true })).toEqual([room("Keynote"), room("Board")]);
    });

    it("counts on the audience, not on who may speak", () => {
        const map = wam(area("keynote", [stage("Keynote"), onlyStaff]), area("seats", [audienceOf("keynote")]));
        expect(stageAreaSpaces(map, ROOM, player)).toEqual([room("Keynote")]);
    });

    it("leaves out a stage nobody listens to, and an audience or a stage that is switched off", () => {
        const off = (property: Property): Property => ({ ...property, disabled: true } as Property);
        const map = wam(
            area("alone", [stage("Alone")]),
            area("keynote", [stage("Keynote")]),
            area("seats", [off(audienceOf("keynote"))]),
            area("panel", [off(stage("Panel"))]),
            area("panelSeats", [audienceOf("panel")])
        );
        expect(stageAreaSpaces(map, ROOM, player)).toEqual([]);
    });

    it("never lists a name that a meeting room of the map carries too", () => {
        const map = wam(
            area("keynote", [stage("Board")]),
            area("seats", [audienceOf("keynote")]),
            area("meeting", [meeting("Board")])
        );
        expect(stageAreaSpaces(map, ROOM, player)).toEqual([]);
    });

    it("lists nothing when the map is not known", () => {
        expect(stageAreaSpaces(undefined, ROOM, player)).toEqual([]);
    });
});
