import type { Readable, Unsubscriber } from "svelte/store";
import type { SpaceInterface } from "../../../Space/SpaceInterface";
import { onACallStore } from "./CallStore";

/**
 * Tells everyone in the world that this person is on a call with a Brick (game #2004, "On a call" for other people).
 *
 * It is a label next to their status, sent as its own flag on the world space and never as a status: Busy and Do not
 * disturb are not read or changed here. It goes out when the call starts and again when it ends, and once more after
 * the space was joined again (the server has a new copy of the person then, and a call that is still on says so
 * again). Nobody is told when there is no call, so a world with no calls sees no traffic from this.
 *
 * Returns what stops it (the scene ends, the connection is replaced).
 */
export function shareOnACall(
    space: Pick<SpaceInterface, "emitUpdateUser" | "reconnected">,
    onACall: Readable<boolean> = onACallStore
): Unsubscriber {
    return shareFlag(space, "onACall", onACall);
}

/** Tells the world when this person starts and stops talking, the same way: a room card says a room with nobody talking is quiet. */
export function shareInConversation(
    space: Pick<SpaceInterface, "emitUpdateUser" | "reconnected">,
    talking: Readable<boolean>
): Unsubscriber {
    return shareFlag(space, "inConversation", talking);
}

function shareFlag(
    space: Pick<SpaceInterface, "emitUpdateUser" | "reconnected">,
    field: "onACall" | "inConversation",
    store: Readable<boolean>
): Unsubscriber {
    let told = false;
    let current = false;
    const stopStore = store.subscribe((now) => {
        current = now;
        if (now === told) return;
        told = now;
        space.emitUpdateUser({ [field]: now });
    });
    // After a reconnect the server holds a new copy of this person without the flag: say it again if the call is on.
    const reconnected = space.reconnected.subscribe(() => {
        told = current;
        if (current) space.emitUpdateUser({ [field]: true });
    });
    return () => {
        stopStore();
        reconnected.unsubscribe();
    };
}
