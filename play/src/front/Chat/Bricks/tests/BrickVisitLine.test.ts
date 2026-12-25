import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

// Only this server's accounts are Bricks
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = { MATRIX_DOMAIN: "server" };
});
const bring = vi.hoisted(() => vi.fn());
vi.mock("../BrickVisitStore", () => ({ bringBrickAlong: bring }));
const mine = vi.hoisted(() => ({ map: new Map<string, { id: string }>() }));
vi.mock("../MyBricksStore", () => ({
    myBricksByChatId: { subscribe: (run: (value: unknown) => void) => (run(mine.map), () => undefined) },
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getRoomId: () => "room",
        getBrickVisit: () => Promise.resolve({ state: "blocked", place: "Souk" }),
    },
}));

import { readBrickVisit, type BrickVisitDid } from "../BrickVisitField";
import { comeFromChat } from "../BrickVisitLine";
import BrickVisitNote from "../BrickVisitNote.svelte";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const BRICK = `@bot_${BOT}:server`;
const ME = "@me:server";
const content = (visit: unknown) => ({ msgtype: "m.text", body: "Heading home.", "universe.brick_visit": visit });

describe("a Brick's direct message about its visit (game #2406)", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        bring.mockReset();
        mine.map = new Map([[BRICK, { id: BOT }]]);
    });

    it("is read only from that Brick's own account", () => {
        const left = { did: "left", brickId: BOT, place: "Lantern Souk" };
        expect(readBrickVisit(BRICK, content(left))).toEqual(left);
        expect(readBrickVisit("@khalid:server", content(left))).toBeUndefined();
        expect(readBrickVisit(BRICK, content({ did: "come", brickId: "another" }))).toBeUndefined();
        expect(readBrickVisit(BRICK, content({ did: "dance", brickId: BOT }))).toBeUndefined();
    });

    it("brings only the person's own Brick, in its own chat, once", async () => {
        const come = { did: "come" as const, brickId: BOT };
        await comeFromChat("$other-chat", BRICK, come, [ME, BRICK, "@third:server"]);
        mine.map = new Map();
        await comeFromChat("$not-mine", BRICK, come, [ME, BRICK]);
        expect(bring).not.toHaveBeenCalled();

        mine.map = new Map([[BRICK, { id: BOT }]]);
        await comeFromChat("$mine", BRICK, come, [ME, BRICK]);
        await comeFromChat("$mine", BRICK, come, [ME, BRICK]);
        expect(bring).toHaveBeenCalledTimes(1);
        expect(bring).toHaveBeenCalledWith(BOT);
    });

    it("says under the reply that it left, and why it could not come", async () => {
        const target = document.body.appendChild(document.createElement("div"));
        const note = new BrickVisitNote({
            target,
            props: {
                messageId: "$left",
                name: "Moss",
                visit: { did: "left", brickId: BOT, place: "Lantern Souk" } as BrickVisitDid,
            },
        });
        expect(target.textContent?.trim()).toBe("Moss left Lantern Souk");

        note.$set({ messageId: "$come", visit: { did: "come", brickId: BOT } });
        await tick();
        expect(target.textContent?.trim()).toBe("");

        bring.mockResolvedValue("not_taken");
        await comeFromChat("$come", BRICK, { did: "come", brickId: BOT }, [ME, BRICK]);
        await tick();
        expect(target.textContent?.trim()).toBe(
            "Souk doesn't take visiting Bricks. Moss still answers in your direct messages here."
        );
        note.$destroy();
    });

    it("says why under the reply when a host asked it to leave, and until when", async () => {
        const target = document.body.appendChild(document.createElement("div"));
        const retryAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        bring.mockResolvedValue({ place: "Lantern Souk", retryAt });
        new BrickVisitNote({
            target,
            props: { messageId: "$wait", name: "Moss", visit: { did: "come", brickId: BOT } },
        });

        await comeFromChat("$wait", BRICK, { did: "come", brickId: BOT }, [ME, BRICK]);
        await tick();

        expect(target.textContent?.trim()).toMatch(
            /^A host asked Moss to leave Lantern Souk\. It can come back tomorrow at \d{1,2}:\d\d\s[AP]M\.$/
        );
    });
});
