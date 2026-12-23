import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { onIdentityChange: () => () => undefined },
}));

import { get } from "svelte/store";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import LL, { setLocale } from "../../../../i18n/i18n-svelte";
import { nextCheckAt, parseGoalItems, sayAsked } from "../BrickGoals";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const read = (over: Record<string, unknown> = {}) =>
    parseGoalItems(
        {
            items: [
                {
                    id: "g1",
                    kind: "goal",
                    words: "Visa in hand",
                    state: "on",
                    nextDueAt: "2099-11-15T13:00:00.000Z",
                    ...over,
                },
            ],
        },
        BRICK
    );

describe("what a chosen goal says", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    it("looks next at the soonest of the goal's own and its checks'", () => {
        const items = read({
            checks: [{ id: "c1", kind: "watch", words: "Check", state: "on", nextDueAt: "2099-11-14T13:00:00.000Z" }],
        });
        expect(nextCheckAt(items[0], items)).toBe(Date.parse("2099-11-14T13:00:00.000Z"));
    });

    it("has no next check while paused, waiting for usage, or with nothing due", () => {
        for (const over of [{ state: "paused" }, { heldSince: "2099-11-01T00:00:00.000Z" }, { nextDueAt: null }]) {
            const items = read(over);
            expect(nextCheckAt(items[0], items)).toBeNull();
        }
    });

    it("says what it asked, with the question its buttons answer", () => {
        const [item] = read({ asking: "unsure", asked: "The visa arrived." });
        expect(sayAsked(item, "Brick", get(LL))).toBe("Asked you in chat: The visa arrived. Is it done?");
    });
});
