import { get, writable } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FriendRequest } from "@workadventure/messages";
import type { FriendsState } from "./FriendsStore";
import { createRequestArrival } from "./RequestArrivalStore";

vi.mock("./FriendsStore", () => ({ friendsStore: { subscribe: () => () => {} } }));

function request(name: string, at: string): FriendRequest {
    return {
        uuid: `uuid-${name}`,
        name,
        chatId: "",
        characterTextures: [],
        sharedWorld: "",
        at,
        metRoom: "",
        metAt: "",
    };
}

function ready(incoming: FriendRequest[]): FriendsState {
    return { status: "ready", list: { friends: [], incoming, outgoing: [], blocked: [], requestBlocked: [] } };
}

describe("requestArrival", () => {
    const kept = new Map<string, string>();
    beforeEach(() => {
        kept.clear();
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => kept.get(key) ?? null,
            setItem: (key: string, value: string) => kept.set(key, value),
        });
    });

    it("shows the newest request that arrived, and each request only once on this device", () => {
        const friends = writable<FriendsState>({ status: "signedOut" });
        const arrival = createRequestArrival(friends);
        friends.set(ready([request("Sara", "2026-12-20T10:00:00.000Z"), request("Omar", "2026-12-21T10:00:00.000Z")]));
        expect(get(arrival)?.name).toBe("Omar");

        arrival.dismiss();
        expect(get(arrival)).toBeUndefined();

        // A new visit: neither shows again, a later one does.
        const again = createRequestArrival(friends);
        expect(get(again)).toBeUndefined();
        friends.set(ready([request("Mona", "2026-12-22T10:00:00.000Z"), request("Sara", "2026-12-20T10:00:00.000Z")]));
        expect(get(again)?.name).toBe("Mona");
    });

    it("goes away once the request is answered or withdrawn", () => {
        const friends = writable<FriendsState>(ready([request("Sara", "2026-12-20T10:00:00.000Z")]));
        const arrival = createRequestArrival(friends);
        const unsubscribe = arrival.subscribe(() => {});
        expect(get(arrival)?.name).toBe("Sara");
        friends.set(ready([]));
        expect(get(arrival)).toBeUndefined();
        unsubscribe();
    });
});
