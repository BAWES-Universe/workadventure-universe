import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    requestAssistanceAboutBill: vi.fn<(bill: unknown, note?: string) => Promise<unknown>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BillAskCard from "../BillAskCard.svelte";

describe("the wrong-bill card", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.clearAllMocks();
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    const byId = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid=${id}]`);
    const press = async (id: string) => {
        byId(id)?.click();
        await new Promise<void>((done) => {
            setTimeout(done);
        });
        await tick();
    };

    it("sends nothing until tapped, then that bill and their words, once; a failure can be tried again", async () => {
        game.requestAssistanceAboutBill.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ sent: true });
        shown = new BillAskCard({
            target,
            props: { ask: { grantKey: "g1", words: "That bill isn't right" }, messageId: "m1" },
        });
        await tick();
        expect(game.requestAssistanceAboutBill).not.toHaveBeenCalled();
        await press("billAskRequest");
        expect(target.querySelector("[role=status]")).not.toBeNull();
        await press("billAskRequest");
        expect(byId("billAskRequest")?.textContent).toContain("Asked today");
        await press("billAskRequest");
        expect(game.requestAssistanceAboutBill).toHaveBeenLastCalledWith({ grantKey: "g1" }, "That bill isn't right");
        expect(game.requestAssistanceAboutBill).toHaveBeenCalledTimes(2);
        expect(byId("billAskNotNow")).toBeNull();
    });

    it("goes away on Not now and sends nothing", async () => {
        shown = new BillAskCard({ target, props: { ask: { lotId: "l1", words: "no" }, messageId: "m2" } });
        await tick();
        await press("billAskNotNow");
        expect(byId("billAskCard")).toBeNull();
        expect(game.requestAssistanceAboutBill).not.toHaveBeenCalled();
    });
});
