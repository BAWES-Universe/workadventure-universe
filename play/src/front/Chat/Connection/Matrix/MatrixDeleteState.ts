import type { Readable } from "svelte/store";
import { derived, get, writable } from "svelte/store";
import type { DeleteState } from "../ChatConnection";

/**
 * What a delete of one message is doing right now ("Deleting…", or "Couldn't delete" with Try again), kept by the id of the message's
 * event. The message that is drawn is sometimes built again after the delete began (a file whose delete failed comes back as a new
 * message, a chat reloaded in between), so the state lives here and every message of that event shows the same one.
 * Session only: nothing is saved, a chat loaded again shows its messages as the chat server has them.
 */
const states = writable(new Map<string, DeleteState>());

/** The state of a message's event, as a store: undefined while nothing is going on. Only those that are drawn listen to it. */
export function deleteStateOf(eventId: string): Readable<DeleteState | undefined> {
    return derived(states, ($states) => $states.get(eventId));
}

/** What the delete of this event is doing now (without listening). */
export function currentDeleteState(eventId: string): DeleteState | undefined {
    return get(states).get(eventId);
}

/** Says what the delete of an event is doing; undefined says it is over (it went through, or a new one starts). */
export function setDeleteState(eventId: string, value: DeleteState | undefined): void {
    states.update(($states) => {
        const next = new Map($states);
        if (value === undefined) next.delete(eventId);
        else next.set(eventId, value);
        return next;
    });
}
