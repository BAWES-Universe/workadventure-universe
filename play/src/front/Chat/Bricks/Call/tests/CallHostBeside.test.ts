/**
 * The call as the game wires it: what the nearby chat and the person's own status say about who is beside them reaches
 * the bot they are on a call with, so a spoken yes can send when nobody is there.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Subject } from "rxjs";
import { writable, type Writable } from "svelte/store";
import { AvailabilityStatus } from "@workadventure/messages";
import { callConnection, callRuntime, stopClearingEndedCalls } from "../CallHost";

const game = vi.hoisted(() => ({
    scene: undefined as unknown as Writable<unknown>,
    status: undefined as unknown as Writable<number>,
}));

vi.mock("../../../../Stores/GameSceneStore", async () => {
    const { writable } = await import("svelte/store");
    game.scene = writable(undefined);
    return { gameSceneStore: game.scene };
});
vi.mock("../../../../Stores/MediaStore", async () => {
    const { writable } = await import("svelte/store");
    game.status = writable(1);
    const microphone = writable(true);
    return {
        availabilityStatusStore: game.status,
        localVoiceIndicatorStore: writable(false),
        requestedMicrophoneState: { ...microphone, enableMicrophone: vi.fn(), disableMicrophone: vi.fn() },
    };
});
vi.mock("../../../../Space/CallMicGate", () => ({ setCallMicGate: vi.fn() }));
vi.mock("../../../../Connection/LocalUserStore", () => ({
    localUserStore: { getLocalUser: () => ({ uuid: "me" }), getChatId: () => null },
}));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        startCall: vi.fn().mockResolvedValue({ started: true, spaceName: "call__x" }),
        endCall: vi.fn().mockResolvedValue(true),
    },
}));

afterEach(() => {
    callConnection.end();
    callRuntime.destroy();
    stopClearingEndedCalls();
});

describe("a call, as the game carries it", () => {
    it("tells the bot who is beside the person as their nearby chat and status change", async () => {
        const participants = writable<Array<{ id: string; name: string; bot: boolean; uuid?: string }>>([]);
        const spaceKind = writable<"none" | "bubble">("none");
        const emitPrivateMessage = vi.fn();
        const space = {
            getName: () => "call__x",
            mySpaceUserId: "room_7",
            usersStore: writable(new Map([["call_bot", { spaceUserId: "call_bot", uuid: "bot-b1" }]])),
            observeUserJoined: new Subject(),
            observeUserLeft: new Subject(),
            onLeaveSpace: new Subject<void>(),
            observePrivateEvent: () => new Subject(),
            observePublicEvent: () => new Subject(),
            emitPrivateMessage,
        };
        game.scene.set({
            proximityChatRoom: { participants, spaceKind },
            spaceRegistry: { joinSpace: () => Promise.resolve(space), leaveSpace: () => Promise.resolve() },
        });
        const room = { id: "!dm", messages: writable([]), sendSpoken: vi.fn() };

        await callConnection.begin("b1", "Nora", room as never);
        const told = () =>
            emitPrivateMessage.mock.calls
                .filter(([message]) => message.$case === "callerBeside")
                .map(([message, to]) => [message.callerBeside.alone as boolean, to as string]);
        expect(told()).toEqual([[true, "call_bot"]]);

        participants.set([{ id: "s", name: "Sam", bot: false, uuid: "sam" }]);
        spaceKind.set("bubble");
        participants.set([]);
        spaceKind.set("none");
        game.status.set(AvailabilityStatus.JITSI);
        expect(told().map(([alone]) => alone)).toEqual([true, false, true, false]);
    });
});
