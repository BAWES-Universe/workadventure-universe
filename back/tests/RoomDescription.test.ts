import { AvailabilityStatus } from "@workadventure/messages";
import { describe, expect, it } from "vitest";
import { describeRoom } from "../src/Services/RoomDescription";

const person = (uuid: string, name: string) => ({ uuid, name, tags: [] as string[] });

describe("describeRoom", () => {
    it("counts everyone in nbUsers, as before, and the bots apart", () => {
        const room = describeRoom("https://play.test/@/u/w/r", [
            person("alice", "Alice"),
            { uuid: "bot-1", name: "Helper", tags: [] },
            { uuid: "abc", name: "Guide", tags: ["bot"] },
            person("guest-1", "Sam"),
        ]);
        expect(room).toEqual({
            roomId: "https://play.test/@/u/w/r",
            nbUsers: 4,
            nbBots: 2,
            peopleNames: ["Alice", "Sam"],
            // "abc" is tagged bot but has no bot account id, so it is listed like anyone who could be asked to leave
            peopleUuids: ["alice", "abc", "guest-1"],
            talkingUuids: [],
        });
    });

    it("names a person once however many tabs they have open, A to Z", () => {
        const room = describeRoom("r", [
            person("zed", "zed"),
            person("me", "Khalid"),
            person("me", "Khalid"),
            person("a", "ahmad"),
        ]);
        expect(room.nbUsers).toBe(4);
        expect(room.nbBots).toBe(0);
        expect(room.peopleNames).toEqual(["ahmad", "Khalid", "zed"]);
        expect(room.peopleUuids).toEqual(["zed", "me", "a"]);
    });

    it("lists no names for a room of bots", () => {
        expect(describeRoom("r", [{ uuid: "bot-1", name: "Helper", tags: ["bot"] }])).toEqual({
            roomId: "r",
            nbUsers: 1,
            nbBots: 1,
            peopleNames: [],
            peopleUuids: [],
            talkingUuids: [],
        });
    });

    it("keeps the id of a person whose role is called bot, so they can still be asked to leave", () => {
        const described = describeRoom("r", [{ uuid: "rana", name: "Rana", tags: ["bot"] }]);
        expect(described.peopleUuids).toEqual(["rana"]);
    });

    it("says who is in a talk: a bubble, a meeting or a podium, in any of their tabs", () => {
        const status = (value: AvailabilityStatus) => () => value;
        const described = describeRoom("r", [
            { ...person("bubble", "A"), group: {} },
            { ...person("meeting", "B"), getAvailabilityStatus: status(AvailabilityStatus.LIVEKIT) },
            { ...person("speaker", "C"), getAvailabilityStatus: status(AvailabilityStatus.SPEAKER) },
            { ...person("busy", "D"), getAvailabilityStatus: status(AvailabilityStatus.DO_NOT_DISTURB) },
            { ...person("alone", "E"), getAvailabilityStatus: status(AvailabilityStatus.ONLINE) },
            person("two-tabs", "F"),
            { ...person("two-tabs", "F"), group: {} },
            { ...person("bot-1", "Helper"), group: {} },
        ]);
        expect(described.talkingUuids).toEqual(["bubble", "meeting", "speaker", "two-tabs"]);
    });
});
