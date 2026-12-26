import { describe, expect, it } from "vitest";
import { MEET_KEY, PEOPLE_KEY, meetContent, readPeople } from "../Meet";

const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";
const lina = {
    uuid: "uuid-lina",
    name: "Lina",
    look: [{ id: "body1", url: "https://pics/body1.png" }],
    sharedWorld: "Sunset Studio",
    bio: "Lighting designer.",
    links: [],
    places: ["Harbour Hall"],
    relationship: "none",
    canAsk: true,
};
const answer = (people: unknown[]) => ({ msgtype: "m.text", [PEOPLE_KEY]: { v: 1, people } });

describe("the profiles a Brick's answer carries", () => {
    it("are read from a bot's message only", () => {
        expect(readPeople(BOT, answer([lina]))).toEqual([lina]);
        expect(readPeople("@sara:matrix.test", answer([lina]))).toEqual([]);
        expect(readPeople(BOT, { msgtype: "m.notice", [PEOPLE_KEY]: { v: 1, people: [lina] } })).toEqual([]);
        expect(readPeople(BOT, { msgtype: "m.text" })).toEqual([]);
    });

    it("never draw a link that is not a web page, a person twice, or a row without a standing", () => {
        const people = readPeople(
            BOT,
            answer([
                { ...lina, links: [{ label: "x", url: "javascript:alert(1)" }] },
                lina,
                { ...lina, uuid: "uuid-2", relationship: "blocked_by_them" },
            ])
        );
        expect(people).toHaveLength(1);
        expect(people[0].links).toEqual([]);
    });

    it("sends a tap as the bot server reads it", () => {
        expect(meetContent({ uuid: "u", name: "Lina", hello: "Hi" })).toEqual({
            [MEET_KEY]: { v: 1, uuid: "u", name: "Lina", hello: "Hi" },
        });
    });
});
