import * as Sentry from "@sentry/node";
import type { SocketData } from "../models/Websocket/SocketData";

type MeetingSocketData = Pick<SocketData, "userUuid" | "isLogged" | "roomId" | "disconnecting">;

export interface MeetingSocket {
    getUserData(): MeetingSocketData;
}

// The most the admin takes in one call; a bubble is far smaller.
const MAX_OTHERS = 50;

/**
 * Tells the admin who signed-in players share a proximity bubble with, for "People you've met". It goes by what the
 * back asks each member to join and leave, which passes through the pusher, so no player's game is trusted for it.
 * Guests (and Bricks, which are not signed in either) are never counted or recorded.
 */
export class BubbleMeetings<S extends MeetingSocket> {
    // bubble space name (it holds the room) => the signed-in players in it
    private readonly members = new Map<string, Set<S>>();
    private readonly bubblesOf = new WeakMap<S, Set<string>>();

    constructor(private readonly record: (userUuid: string, otherUuids: string[], playUri: string) => Promise<void>) {}

    /** The back asked this player to join the bubble. */
    joined(socket: S, spaceName: string): void {
        const data = socket.getUserData();
        if (!data.isLogged || data.disconnecting) return;

        let members = this.members.get(spaceName);
        if (!members) {
            members = new Set();
            this.members.set(spaceName, members);
        }
        if (members.has(socket)) return;
        const others = [...new Set([...members].map((member) => member.getUserData().userUuid))].filter(
            (uuid) => uuid !== data.userUuid
        );
        members.add(socket);
        let bubbles = this.bubblesOf.get(socket);
        if (!bubbles) {
            bubbles = new Set();
            this.bubblesOf.set(socket, bubbles);
        }
        bubbles.add(spaceName);

        // One call covers each pair both ways: whoever joins second reports the ones already there.
        if (others.length === 0) return;
        this.record(data.userUuid, others.slice(0, MAX_OTHERS), data.roomId).catch((error) => {
            console.warn("BubbleMeetings => could not record who met", error);
            Sentry.captureException(error);
        });
    }

    /** The back asked this player to leave the bubble. */
    left(socket: S, spaceName: string): void {
        this.bubblesOf.get(socket)?.delete(spaceName);
        const members = this.members.get(spaceName);
        members?.delete(socket);
        if (members?.size === 0) this.members.delete(spaceName);
    }

    /** A socket is closing. */
    closed(socket: S): void {
        for (const spaceName of [...(this.bubblesOf.get(socket) ?? [])]) this.left(socket, spaceName);
    }
}
