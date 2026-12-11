/**
 * The same delete flow against the real matrix-js-sdk (a real client and room, only the network is faked), to prove what the
 * rest of the delete code relies on: a deletion that fails stays queued as "not sent" and holds back later sends until it is
 * taken back, and taking it back shows the message again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import {
    EventStatus,
    MatrixEvent,
    PendingEventOrdering,
    Room,
    RoomEvent,
    createClient,
    type MatrixClient,
} from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(() => ({ url: Promise.resolve(undefined), release: vi.fn() })),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
import { SEND_GROUP_KEY, SEND_TOTAL_KEY } from "../MatrixMediaGroup";
import { currentDeleteState, setDeleteState } from "../MatrixDeleteState";

const ROOM_ID = "!dm:hs.test";
const USER_ID = "@me:hs.test";

let online = true;
/** How many requests the chat server takes before it stops answering (offline from then on). */
let takes = Infinity;
let requests: string[] = [];
let counter = 0;

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    requests.push(
        `${init?.method ?? "GET"} ${typeof input === "string" ? input : input instanceof URL ? input.href : input.url}`
    );
    if (!online || takes <= 0) return Promise.reject(new TypeError("Failed to fetch"));
    takes--;
    counter++;
    return Promise.resolve(
        new Response(JSON.stringify({ event_id: `$sent${counter}` }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        })
    );
}

let client: MatrixClient;
let room: Room;

function liveMessage(id: string): MatrixEvent {
    const event = new MatrixEvent({
        event_id: id,
        type: "m.room.message",
        sender: USER_ID,
        room_id: ROOM_ID,
        origin_server_ts: Date.now(),
        content: { msgtype: "m.text", body: "hello" },
    });
    void room.addLiveEvents([event]);
    return event;
}

beforeEach(() => {
    online = true;
    takes = Infinity;
    requests = [];
    counter = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    client = createClient({
        baseUrl: "https://hs.test",
        userId: USER_ID,
        accessToken: "token",
        fetchFn: fakeFetch as unknown as typeof fetch,
    });
    room = new Room(ROOM_ID, client, USER_ID, { pendingEventOrdering: PendingEventOrdering.Detached });
    client.store.storeRoom(room);
    for (const id of ["$a", "$g-0", "$g-1", "$g-2"]) setDeleteState(id, undefined);
});

afterEach(() => {
    vi.restoreAllMocks();
});

async function until(check: () => boolean) {
    for (let i = 0; i < 200 && !check(); i++) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 5);
        });
    }
    expect(check()).toBe(true);
}

describe("a delete that fails, with the real chat SDK", () => {
    it("goes through and says nothing when the chat server takes it", async () => {
        const event = liveMessage("$a");
        const message = new MatrixChatMessage(event, room);
        message.remove();
        expect(get(message.deleteState)).toEqual({ kind: "deleting", done: 0, total: 1 });
        await until(() => get(message.deleteState) === undefined);
        expect(requests.some((request) => request.startsWith("PUT") && request.includes("/redact/%24a/"))).toBe(true);
    });

    it("shows the message again with Couldn't delete when the deletion cannot be sent (offline), and does not hold back later sends", async () => {
        const event = liveMessage("$a");
        const message = new MatrixChatMessage(event, room);
        const restored = vi.fn();
        room.on(RoomEvent.RedactionCancelled, restored);
        online = false;
        message.remove();
        await until(() => get(message.deleteState)?.kind === "failed");
        expect(get(message.deleteState)).toEqual({ kind: "failed", failed: 1, total: 1 });
        // The deletion is no longer waiting in the room, the SDK told the room, and the event is not marked deleted any more
        expect(room.getPendingEvents()).toHaveLength(0);
        expect(restored).toHaveBeenCalledTimes(1);
        expect(event.localRedactionEvent()).toBeNull();
        // The next thing the person sends is not held back by the failed deletion
        online = true;
        const sent = await client.sendTextMessage(ROOM_ID, "still works");
        expect(sent.event_id).toMatch(/^\$sent/);
        // Try again goes through now
        message.remove();
        expect(get(message.deleteState)).toEqual({ kind: "deleting", done: 0, total: 1 });
        await until(() => get(message.deleteState) === undefined);
    });

    it("would hold back later sends if the failed deletion were left waiting (why it is taken back at once)", async () => {
        const event = liveMessage("$a");
        online = false;
        await client.redactEvent(ROOM_ID, event.getId()!).catch(() => undefined);
        expect(room.getPendingEvents().map((pending) => pending.status)).toEqual([EventStatus.NOT_SENT]);
        online = true;
        await expect(client.sendTextMessage(ROOM_ID, "held back")).rejects.toThrow(/blocked/);
    });

    it("a gallery that is only partly deleted: the files that went stay gone, the ones that did not come back under one line", async () => {
        const files = [0, 1, 2].map((place) => {
            const event = new MatrixEvent({
                event_id: `$g-${place}`,
                type: "m.room.message",
                sender: USER_ID,
                room_id: ROOM_ID,
                origin_server_ts: Date.now() + place,
                content: {
                    msgtype: "m.image",
                    body: `beach-${place}.jpg`,
                    url: `mxc://hs.test/beach-${place}`,
                    info: { mimetype: "image/jpeg" },
                    [SEND_GROUP_KEY]: "g",
                    [SEND_TOTAL_KEY]: 3,
                },
            });
            void room.addLiveEvents([event]);
            return new MatrixChatMessage(event, room);
        });
        files[0].joinGroup(files);
        const restored = vi.fn();
        room.on(RoomEvent.RedactionCancelled, restored);
        // The chat server takes the first deletion, then stops answering
        takes = 1;
        files[0].remove();
        await until(() => get(files[0].deleteState)?.kind === "failed");
        // The first file is sent last, so the queue that gave up took it with the second file
        expect(get(files[0].deleteState)).toEqual({ kind: "failed", failed: 2, total: 3 });
        expect(currentDeleteState("$g-1")).toBeUndefined();
        expect(restored).toHaveBeenCalledTimes(2);
        // Only the deletion the server took is left (it waits for its echo from the sync); nothing unsent holds back later sends
        expect(room.getPendingEvents().map((pending) => pending.status)).toEqual([EventStatus.SENT]);
    });
});
