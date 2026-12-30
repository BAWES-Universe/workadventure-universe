import { tick } from "svelte";
import { readable } from "svelte/store";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { visitorInbox, type VisitorReceipt } from "../visitor";
import VisitorThanks from "../VisitorThanks.svelte";

const game = vi.hoisted(() => ({ visitorThanks: vi.fn(), onIdentityChange: vi.fn(() => () => undefined) }));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
const offer = {
    id: "help",
    brick: "Scout",
    owner: "Noor",
    person: "Rami",
    kind: "svg",
    artifactId: "picture",
    thanked: false,
};
let cards: Map<string, VisitorReceipt>;
let off: () => void;
let ui: VisitorThanks | undefined;
function open() {
    off = visitorInbox("scout", [
        { id: "older", artifact: { id: "picture" } },
        { id: "current", artifact: { id: "picture" } },
    ]).subscribe((rows) => {
        cards = rows;
    });
}
const settle = async () => {
    await tick();
    await tick();
    await tick();
};
beforeEach(() => {
    vi.clearAllMocks();
    game.visitorThanks.mockResolvedValue({ offers: [offer] });
});
afterEach(() => {
    off?.();
    ui?.$destroy();
    ui = undefined;
    document.body.innerHTML = "";
});
describe("A visitor's private thank you", () => {
    it("shows one exact name-bound line only for a delivered artifact and prevents a double tap", async () => {
        open();
        await settle();
        expect(Array.from(cards.keys())).toEqual(["current"]);
        ui = new VisitorThanks({
            target: document.body,
            props: { offer: cards.get("current")!, language: "en-US", deleted: readable(false) },
        });
        expect(document.body.textContent).toContain("Drew a picture for Rami");
        const yes = document.querySelector("button")!;
        game.visitorThanks.mockResolvedValueOnce({ ok: true });
        yes.click();
        yes.click();
        await settle();
        expect(game.visitorThanks.mock.calls.filter((c) => c[1])).toEqual([
            ["scout", { id: "help", action: "thank", preview: { brick: "Scout", owner: "Noor", person: "Rami" } }],
        ]);
    });
    it("keeps a late refusal from changing the replacement card", async () => {
        open();
        await settle();
        let finish!: (accepted: boolean) => void;
        const first = {
            ...cards.get("current")!,
            tap: () =>
                new Promise<boolean>((resolve) => {
                    finish = resolve;
                }),
        };
        ui = new VisitorThanks({
            target: document.body,
            props: { offer: first, language: "en-US", deleted: readable(false) },
        });
        document.querySelector("button")!.click();
        await tick();
        expect(document.querySelector("button")!.disabled).toBe(true);
        ui.$set({ offer: cards.get("current")! });
        await tick();
        expect(document.querySelector("button")!.disabled).toBe(false);
        finish(false);
        await settle();
        expect(document.querySelector('[role="alert"]')).toBeNull();
    });
    it("drops cards after account change and rejects stale taps", async () => {
        open();
        await settle();
        const old = cards.get("current")!;
        const reset = game.onIdentityChange.mock.calls[0] as unknown as [() => void];
        reset[0]();
        expect(cards.size).toBe(0);
        expect(await old.tap("thank")).toBe(false);
        expect(game.visitorThanks).toHaveBeenCalledTimes(1);
    });
    it("drops unknown types, other chats, and old Orbit", async () => {
        game.visitorThanks.mockResolvedValueOnce({
            offers: [
                { ...offer, kind: "chat" },
                { ...offer, artifactId: "elsewhere" },
            ],
        });
        open();
        await settle();
        expect(cards.size).toBe(0);
        off();
        game.visitorThanks.mockRejectedValueOnce(new Error("404"));
        open();
        await settle();
        expect(cards.size).toBe(0);
    });
    it("supports undo in Arabic, hides deleted cards and never sends on mount", async () => {
        game.visitorThanks.mockResolvedValueOnce({ offers: [{ ...offer, thanked: true }] });
        open();
        await settle();
        ui = new VisitorThanks({
            target: document.body,
            props: { offer: cards.get("current")!, language: "ar-SA", deleted: readable(false) },
        });
        expect(document.querySelector("section")?.dir).toBe("rtl");
        expect(document.body.textContent).toContain("رسم صورة لـRami");
        expect(game.visitorThanks).toHaveBeenCalledTimes(1);
        document.querySelector("button")?.click();
        await settle();
        expect(game.visitorThanks).toHaveBeenCalledWith("scout", { id: "help", action: "undo" });
        ui.$set({ deleted: readable(true) });
        await tick();
        expect(document.querySelector("button")).toBeNull();
    });
});
