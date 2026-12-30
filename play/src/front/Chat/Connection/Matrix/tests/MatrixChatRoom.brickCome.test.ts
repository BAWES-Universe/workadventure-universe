import { beforeEach, describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import type { MatrixEvent } from "matrix-js-sdk";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = { MATRIX_DOMAIN: "server" };
});
vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Rules/StatusRules/statusChangerFunctions", () => ({}));
vi.mock("../../../../Phaser/Game/UI/UIWebsiteManager", () => ({ uiWebsiteManager: {} }));
const come = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../../Bricks/BrickVisitLine", () => ({ comeFromChat: come }));

import { MatrixChatRoom } from "../MatrixChatRoom";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const BRICK = `@bot_${BOT}:server`;
const ME = "@me:server";

function event(id: string, sender: string, txn?: string, visit?: unknown) {
    return {
        getId: () => id,
        getSender: () => sender,
        getTxnId: () => txn,
        getOriginalContent: () => ({ msgtype: "m.text", body: "x", "universe.brick_visit": visit }),
    } as unknown as MatrixEvent;
}

describe("MatrixChatRoom: a Brick that says it comes (game #2406)", () => {
    let room: { comeIfAsked: (event: MatrixEvent, isFresh: boolean) => void };
    const reply = (id: string) => event(id, BRICK, undefined, { did: "come", brickId: BOT });
    const settle = () =>
        new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });

    beforeEach(() => {
        come.mockClear();
        room = Object.assign(Object.create(MatrixChatRoom.prototype), {
            matrixRoom: { client: { getSafeUserId: () => ME } },
            members: writable([{ id: ME }, { id: BRICK }]),
            wroteFromHere: false,
        });
    });

    it("is brought by the tab the person wrote from", async () => {
        room.comeIfAsked(event("$mine", ME, "m1"), true);
        room.comeIfAsked(reply("$reply"), true);
        await settle();
        expect(come).toHaveBeenCalledWith("$reply", BRICK, { did: "come", brickId: BOT }, [ME, BRICK]);
    });

    it("is not brought by another tab, or for an old reply", async () => {
        room.comeIfAsked(event("$elsewhere", ME), true);
        room.comeIfAsked(reply("$reply"), true);
        room.comeIfAsked(event("$mine", ME, "m1"), true);
        room.comeIfAsked(reply("$old"), false);
        await settle();
        expect(come).not.toHaveBeenCalled();
    });
});
