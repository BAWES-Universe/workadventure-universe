import { afterEach, describe, expect, it, vi } from "vitest";
import { get, type Writable } from "svelte/store";
import { Subject } from "rxjs";
import { gameSceneStore } from "../../Stores/GameSceneStore";
import { leaveCall, mountPrivateCalls, privateCall } from "./PrivateCallStore";

vi.mock("../../Stores/GameSceneStore", async () => {
    const { writable } = await import("svelte/store");
    return { gameSceneStore: writable(undefined) };
});
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: { isLogged: () => true, getLocalUser: () => ({ uuid: "me" }) },
}));
vi.mock("../../WebRtc/BlackListManager", async () => {
    const { Subject } = await import("rxjs");
    return { blackListManager: { isBlackListed: () => false, onBlockStream: new Subject() } };
});
vi.mock("../Stores/FriendsStore", async () => {
    const { writable } = await import("svelte/store");
    return { friendsStore: writable({ status: "loading" }), FRIENDS_RETRY_DELAYS_MS: [60_000] };
});
vi.mock("../Stores/RingStore", () => ({ RING_MS: 60_000 }));
vi.mock("./SendCallHistory", () => ({ sendCallHistory: vi.fn() }));

const scene = gameSceneStore as unknown as Writable<{ connection: unknown } | undefined>;

const active = {
    callId: "lilac",
    phase: "active",
    peerUuid: "them",
    name: "Lina",
    chatId: "",
    isFriend: true,
    spaceName: "private-call-lilac",
};

/** A connection to the server: what was asked of it, and a way to have it tell us things. */
function server() {
    const updates = new Subject<{ update: unknown }>();
    const asked: string[] = [];
    const connection = {
        friendsUpdateMessageStream: updates,
        serverDisconnected: new Subject<void>(),
        queryPrivateCall: (query: { action: string; callId: string }) => {
            asked.push(query.callId ? `${query.action} ${query.callId}` : query.action);
            return Promise.resolve({ result: "ok", callFrom: "friends", grants: [] });
        },
    };
    const tell = (event: object) => updates.next({ update: { $case: "privateCallEvent", privateCallEvent: event } });
    return { connection, asked, tell };
}

describe("a private call hung up while the server can't be reached", () => {
    let unmount: (() => void) | undefined;
    afterEach(() => {
        unmount?.();
        scene.set(undefined);
        privateCall.set(undefined);
    });

    it("stays hung up when the server brings it back", () => {
        unmount = mountPrivateCalls();
        const before = server();
        scene.set({ connection: before.connection });
        before.tell(active);
        expect(get(privateCall)?.phase).toBe("active");

        scene.set(undefined);
        expect(get(privateCall)?.phase).toBe("reconnecting");
        leaveCall();

        const after = server();
        scene.set({ connection: after.connection });
        after.tell(active);
        expect(get(privateCall)).toBeUndefined();
        expect(after.asked).toContain("leave lilac");

        // Once the server has ended it, and for any other call, nothing is held back
        after.tell({ ...active, phase: "ended" });
        after.tell({ ...active, callId: "another", phase: "incoming" });
        expect(get(privateCall)?.callId).toBe("another");
    });
});
