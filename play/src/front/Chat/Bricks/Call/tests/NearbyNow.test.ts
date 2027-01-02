import { describe, expect, it } from "vitest";
import { get, writable } from "svelte/store";
import { AvailabilityStatus } from "@workadventure/messages";
import { nearbyNowOf, someoneBeside, type NearbyNow } from "../NearbyNow";

describe("who is with the person now", () => {
    it("lists people only, in the game's order, and the kind of place", () => {
        const participants = writable([
            { id: "a", name: " Ana ", bot: false },
            { id: "bot", name: "Nora", bot: true },
            { id: "b", name: "", bot: false },
        ]);
        const spaceKind = writable<"none" | "bubble" | "meeting" | "stream">("bubble");
        const now = nearbyNowOf({ participants, spaceKind });
        expect(get(now)).toEqual({
            kind: "bubble",
            people: [
                { id: "a", name: "Ana" },
                { id: "b", name: "b" },
            ],
        });
        spaceKind.set("meeting");
        expect(get(now).kind).toBe("meeting");
    });

    it("leaves out another tab or device of the person's own account", () => {
        const participants = writable([
            { id: "tab2", name: "Khalid", bot: false, uuid: "me" },
            { id: "tab3", name: "Khalid", bot: false, chatId: "@me:x" },
            { id: "sara", name: "Sara", bot: false, uuid: "sara", chatId: "@sara:x" },
        ]);
        const now = nearbyNowOf({ participants, spaceKind: writable("bubble") }, () => ({
            uuid: "me",
            chatId: "@me:x",
        }));
        expect(get(now).people).toEqual([{ id: "sara", name: "Sara", uuid: "sara" }]);
    });
});

describe("whether someone may be beside the person", () => {
    const ONLINE_NOW = AvailabilityStatus.ONLINE;
    const sam = { id: "s", name: "Sam" };
    const { ONLINE, BUSY } = AvailabilityStatus;

    it.each([
        ["nobody around", { kind: "none", people: [] }, ONLINE, false],
        ["a bubble with a bot alone", { kind: "bubble", people: [] }, BUSY, false],
        ["a bubble with a person", { kind: "bubble", people: [sam] }, ONLINE, true],
        ["a meeting room, whoever is listed", { kind: "meeting", people: [] }, ONLINE, true],
        ["a speaker zone", { kind: "stream", people: [] }, ONLINE, true],
        ["a game that can't tell yet", { kind: "none", people: [], unsure: true }, ONLINE, true],
    ] satisfies Array<[string, NearbyNow, AvailabilityStatus, boolean]>)("%s", (_name, now, status, beside) => {
        expect(someoneBeside(now, status)).toBe(beside);
    });

    it.each([
        AvailabilityStatus.JITSI,
        AvailabilityStatus.BBB,
        AvailabilityStatus.LIVEKIT,
        AvailabilityStatus.SPEAKER,
        AvailabilityStatus.LISTENER,
    ])("counts a meeting or a stage the nearby chat does not show (status %s)", (status) => {
        expect(someoneBeside({ kind: "none", people: [] }, status)).toBe(true);
    });

    it("does not say alone while a space is still being joined", () => {
        const participants = writable<Array<{ id: string; name: string; bot: boolean }>>([]);
        const joiningSpace = writable(true);
        const now = nearbyNowOf({ participants, spaceKind: writable("none"), joiningSpace });
        expect(someoneBeside(get(now), ONLINE_NOW)).toBe(true);
        joiningSpace.set(false);
        expect(someoneBeside(get(now), ONLINE_NOW)).toBe(false);
    });

    it("can't tell while a bubble's members are not listed yet", () => {
        const participants = writable<Array<{ id: string; name: string; bot: boolean }>>([]);
        const now = nearbyNowOf({ participants, spaceKind: writable("bubble") });
        expect(get(now).unsure).toBe(true);
        participants.set([{ id: "bot", name: "Nora", bot: true }]);
        expect(get(now).unsure).toBeUndefined();
    });
});
