import { derived, readable } from "svelte/store";
import type { Readable } from "svelte/store";
import { unopenedBrickCountOf } from "../Bricks/BrickChat";
import { loadMyBricks, refreshMyChatId } from "../Bricks/MyBricksStore";
import type { ChatConnectionInterface } from "../Connection/ChatConnection";

const counts = new WeakMap<ChatConnectionInterface, { nearby: Readable<number>; count: Readable<number> }>();

/** One total for the chat button, Picture in Picture and the installed app, including a Brick never opened. */
export function unreadCountOf(connection: ChatConnectionInterface, nearby: Readable<number>): Readable<number> {
    const existing = counts.get(connection);
    if (existing?.nearby === nearby) return existing.count;

    const roomsTotal = derived(
        [connection.rooms, connection.directRooms, connection.invitations],
        (groups, set) => {
            // A room can briefly be in two lists as an invitation is accepted.
            const counters = new Set(groups.flat().map((room) => room.unreadNotificationCount));
            let total = 0;
            let ready = false;
            const stops = Array.from(counters, (counter) => {
                let last = 0;
                return counter.subscribe((value) => {
                    total += value - last;
                    last = value;
                    if (ready) set(total);
                });
            });
            ready = true;
            set(total);
            return () => stops.forEach((stop) => stop());
        },
        0
    );
    const total = derived(
        [roomsTotal, nearby, unopenedBrickCountOf(connection)],
        ([rooms, proximity, bricks]) => rooms + proximity + bricks
    );
    const count = readable(0, (set) => {
        // Populate the count even before the person first opens the Chats list.
        const stopStatus = connection.connectionStatus.subscribe((status) => {
            if (status !== "ONLINE") return;
            refreshMyChatId();
            loadMyBricks().catch((error: unknown) => console.error(error));
        });
        const stopTotal = total.subscribe(set);
        return () => {
            stopTotal();
            stopStatus();
        };
    });
    counts.set(connection, { nearby, count });
    return count;
}
