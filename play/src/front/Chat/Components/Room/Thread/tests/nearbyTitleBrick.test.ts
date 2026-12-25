import { beforeAll, describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { nearbyTitleLines } from "../nearbyTitle";
import { loadLocale } from "../../../../../../i18n/i18n-util.sync";
import LL, { setLocale } from "../../../../../../i18n/i18n-svelte";

describe("the nearby chat's header with a visiting Brick (game #2406)", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    const moss = { id: "r_2", name: "Moss", uuid: "bot-moss", visiting: "Khalid" };
    const lines = (people: (typeof moss)[], own: string[] = []) =>
        nearbyTitleLines({ kind: "withPeople", people, areaName: undefined }, "Moss", get(LL), own);

    it("is named after the Brick and says whose it is", () => {
        expect(lines([moss])).toMatchObject({ title: "Moss", subtitle: "Khalid's Brick, visiting this room" });
        expect(lines([moss], ["moss"]).subtitle).toBe("Your Brick, visiting this room with you");
    });

    it("stays the nearby chat once someone else is there too", () => {
        expect(lines([moss, { ...moss, id: "r_3", uuid: "u-sara", visiting: "" }]).title).not.toBe("Moss");
    });
});
