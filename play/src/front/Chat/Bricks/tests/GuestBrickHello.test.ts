import { get, readable } from "svelte/store";
import { expect, it, vi } from "vitest";
import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import { carriedPart, newGuestChat, serializeGuestChat, withLine } from "../GuestBrick";
import { GuestBrickChatRoom, type GuestBrickDeps } from "../GuestBrickChatRoom";

vi.mock("../BrickLookPicture", async () => {
    const store = await import("svelte/store");
    return { brickPicture: () => store.readable(undefined) };
});

function device(saved: string | null = null) {
    const ask = vi.fn<GuestBrickDeps["ask"]>().mockResolvedValue({ kind: "reply", text: "Yes.", needsAccount: false });
    const deps: GuestBrickDeps = {
        ll: readable({ chat: { brick: { guest: { name: () => "Brick" } } } } as TranslationFunctions),
        guestId: () => "first",
        roomUrl: () => "/@/bawes/universe/hq",
        ask,
        readSaved: () => saved,
        save: (raw) => (saved = raw),
        drop: () => (saved = null),
        now: () => 1000,
        keepMs: 500,
        newTurnId: () => "one",
    };
    return { deps, ask, open: () => new GuestBrickChatRoom(deps) };
}

const words = (room: GuestBrickChatRoom) => get(room.messages).map((message) => get(message.content).body);

it("keeps the shown guest greeting with the first turn, outside carry numbering and without an extra request", async () => {
    const { deps, ask, open } = device();
    const room = open();
    room.rememberHello("I can show you around.", new Date(900));
    expect(ask).not.toHaveBeenCalled();
    expect(deps.readSaved()).toBeNull();
    room.sendMessage("Can you?");
    await vi.waitFor(() => expect(words(room)).toEqual(["I can show you around.", "Can you?", "Yes."]));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0].history).toEqual([{ from: "brick", text: "I can show you around." }]);
    const restored = open();
    expect(words(restored)).toEqual(words(room));
    expect(get(restored.messages)[0].date?.getTime()).toBe(900);
    const chat = restored.current();
    if (!chat) throw new Error("Missing conversation");
    expect(carriedPart(chat, 0).lines.map((line) => line.text)).toEqual(["Can you?", "Yes."]);
    deps.now = () => 1501;
    expect(words(open())).toEqual([]);
    expect(deps.readSaved()).toBeNull();
});

it("never backfills earlier conversations or leaks a pending greeting across guest identities", async () => {
    const old = withLine(newGuestChat("first", 800), { from: "guest", at: 850, text: "Previous" });
    const { open, deps, ask } = device(serializeGuestChat(old));
    const room = open();
    room.rememberHello("New greeting", new Date(900));
    expect(words(room)).toEqual(["Previous"]);
    deps.guestId = () => "second";
    room.refresh();
    room.rememberHello("Second greeting", new Date(950));
    deps.guestId = () => "third";
    room.sendMessage("Next");
    await vi.waitFor(() => expect(words(room)).toEqual(["Next", "Yes."]));
    expect(ask.mock.calls[0][0].history).toEqual([]);
});
