import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";

const room = vi.hoisted(() => ({
    players: new Map<number, { userId: number; userUuid: string }>(),
    tags: ["bot", "visiting:Khalid"],
    areas: new Map<string, { name: string; properties: { type: string; searchable?: boolean }[] }>(),
}));
vi.mock("../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        getCurrentGameScene: () => ({
            MapPlayersByKey: room.players,
            allUsersInWorldStore: {
                subscribe: (run: (value: unknown) => void) => {
                    run(new Map([["u", { uuid: `bot-${BOT}`, spaceUserId: "s_9", tags: room.tags }]]));
                    return () => undefined;
                },
            },
            getGameMapFrontWrapper: () => ({ getAreas: () => room.areas }),
        }),
    },
}));

import TakeMeRow from "../TakeMeRow.svelte";
import { foldForSearch, matchingPlaces, MOST_PLACES, placeNames, takeMeQuery } from "../TakeMePlaces";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";

const area = (name: string, searchable = true) => ({
    name,
    properties: [{ type: "areaDescriptionProperties", searchable }],
});

describe('the places offered while "Take me to " is typed (game #2406)', () => {
    it("starts only where the message starts with the person's own words", () => {
        expect(takeMeQuery("Take me to&nbsp;", "Take me to ")).toBe("");
        expect(takeMeQuery("Take me to", "Take me to ")).toBe("");
        expect(takeMeQuery("take me to\u00a0Te", "Take me to ")).toBe("te");
        expect(takeMeQuery("Take me tomorrow", "Take me to ")).toBeUndefined();
        expect(takeMeQuery("Please take me to Tea", "Take me to ")).toBeUndefined();
        expect(takeMeQuery("خذني الى الشاي", "خذني إلى ")).toBe("الشاي");
        expect(takeMeQuery("带我去茶", "带我去")).toBe("茶");
    });

    it("offers only the named places the Brick can walk to", () => {
        expect(
            placeNames([area("Tea Garden"), area("Store", false), area("  "), { name: "Door", properties: [] }])
        ).toEqual(["Tea Garden"]);
    });

    it("matches whatever the case or the way an Arabic word is written, names that start with it first", () => {
        const names = ["Upper Terrace", "Tea Garden", "Market", "الحديقة", "مكتبة الأمل"];
        expect(matchingPlaces(names, "te")).toEqual(["Tea Garden", "Upper Terrace"]);
        expect(matchingPlaces(names, "حديق")).toEqual(["الحديقة"]);
        expect(matchingPlaces(names, "الامل")).toEqual(["مكتبة الأمل"]);
        expect(foldForSearch("مَكْتَبَة")).toBe(foldForSearch("مكتبه"));
        expect(matchingPlaces(names, "zzz")).toEqual([]);
        expect(
            matchingPlaces(
                Array.from({ length: 20 }, (_, at) => `Room ${at}`),
                ""
            )
        ).toHaveLength(MOST_PLACES);
    });
});

describe("the row above the message box", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        room.players = new Map([[9, { userId: 9, userUuid: `bot-${BOT}` }]]);
        room.tags = ["bot", "visiting:Khalid"];
        room.areas = new Map([
            ["1", area("Tea Garden")],
            ["2", area("Terrace")],
            ["3", area("Library")],
        ]);
    });

    function row(message: string) {
        const target = document.body.appendChild(document.createElement("div"));
        const component = new TakeMeRow({ target, props: { brickId: BOT, message } });
        const chips = () => [...target.querySelectorAll("button")].map((chip) => chip.textContent?.trim());
        return { target, component, chips };
    }

    it("filters as the person types, and a tap says the whole sentence", async () => {
        const { target, component, chips } = row("Take me to ");
        expect(chips()).toEqual(["Tea Garden", "Terrace", "Library"]);
        const picked = vi.fn();
        component.$on("pick", (event: CustomEvent<string>) => picked(event.detail));
        component.$set({ message: "Take me to te" });
        await tick();
        expect(chips()).toEqual(["Tea Garden", "Terrace"]);
        target.querySelector("button")?.click();
        expect(picked).toHaveBeenCalledWith("Take me to Tea Garden");
        component.$set({ message: "Take me to zoo" });
        await tick();
        expect(target.querySelector('[data-testid="takeMePlaces"]')).toBeNull();
    });

    it("is not there for another sentence, or when the Brick is not here on a visit", () => {
        expect(row("Who is here?").chips()).toEqual([]);
        room.tags = ["bot"];
        expect(row("Take me to ").chips()).toEqual([]);
        room.tags = ["bot", "visiting:Khalid"];
        room.players = new Map();
        expect(row("Take me to ").chips()).toEqual([]);
    });
});
