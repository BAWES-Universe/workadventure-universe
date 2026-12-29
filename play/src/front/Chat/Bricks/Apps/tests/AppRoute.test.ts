import { describe, expect, it, vi } from "vitest";
import { APP_ROUTE_KEY, chosenWay, parseRouteChoices, pickWay, readAppRoute, waysInto } from "../AppRoute";

const card = {
    appName: "Linear",
    serverId: "srv-own",
    connectionId: "conn-own",
    signIn: "signIn",
    signedInAt: "2026-12-22T10:00:00.000Z",
    can: ["reads", "adds"],
};
const way = (serverId: string, over: Record<string, unknown> = {}) => ({
    serverId,
    signIn: "signIn",
    group: "a",
    selected: false,
    picked: false,
    best: false,
    canChoose: true,
    issue: null,
    can: [],
    signedInAt: null,
    ...over,
});
const answer = { revision: "r1", choices: [way("own", { selected: true }), way("quick", { signIn: "quick" })] };

describe("two ways into one App", () => {
    it("reads the card from a bot's message only", () => {
        const content = { msgtype: "m.text", [APP_ROUTE_KEY]: card };
        expect(readAppRoute("@bot_brick:matrix.example", content)).toEqual(card);
        expect(readAppRoute("@sara:x", content)).toBeUndefined();
        expect(
            readAppRoute("@bot_brick:matrix.example", {
                msgtype: "m.text",
                [APP_ROUTE_KEY]: { ...card, serverId: "" },
            })
        ).toBeUndefined();
    });

    it("shows a choice only where an App has two ways, and marks the one in use", () => {
        const all = parseRouteChoices(answer);
        expect(waysInto(all, "quick").map((one) => one.serverId)).toEqual(["own", "quick"]);
        expect(chosenWay(waysInto(all, "own"))?.serverId).toBe("own");
        expect(waysInto(parseRouteChoices({ revision: "r", choices: [way("own")] }), "own")).toEqual([]);
        // Two of the person's own, not picked yet: both in use, so neither is marked
        expect(chosenWay([way("a", { selected: true }), way("b", { selected: true })] as never)).toBeUndefined();
    });

    it("keeps the pick on the list as it is now, and says when it could not", async () => {
        const steps = { read: vi.fn().mockResolvedValue(answer), pick: vi.fn().mockResolvedValue(undefined) };
        expect(await pickWay("brick", "own", steps)).toBe("done");
        expect(steps.pick).toHaveBeenCalledWith("brick", "own", "r1");
        expect(await pickWay("brick", "gone", steps)).toBe("gone");
        steps.pick.mockRejectedValueOnce(new Error("409"));
        expect(await pickWay("brick", "quick", steps)).toBe("failed");
        steps.pick.mockClear();
        steps.read.mockResolvedValueOnce({ revision: "r2", choices: [way("own", { selected: true, picked: true })] });
        expect(await pickWay("brick", "own", steps)).toBe("done");
        expect(steps.pick).not.toHaveBeenCalled();
    });
});
