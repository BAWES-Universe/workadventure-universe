import type { Readable } from "svelte/store";
import { derived, get, writable } from "svelte/store";

import { isPrivateSpace, privateGate, type PrivateGate } from "../Chat/Calls/PrivateMediaRoutes";

/**
 * Who has the person's microphone while they are on a call with a Brick (game #2004, check 64). The microphone goes to
 * the call or to the people around, never to both:
 *   "bot":    the call is on. Only the call's space carries the microphone; every other space, a nearby bubble included,
 *             carries nothing of it.
 *   "people": the call is on hold, or over. The call's space carries nothing; the others carry it as they always did.
 * While no call is live there is no gate, and every space behaves exactly as shipped.
 *
 * A Brick stays audio only. A private call wins until released, even if the previous Brick finishes cleanup late.
 */
export type CallMicGate = { spaceName: string; owner: "bot" | "people" } | PrivateGate;

const gate = writable<CallMicGate | undefined>(undefined);

export const callMicGate: Readable<CallMicGate | undefined> = derived(
    [gate, privateGate],
    ([brick, call]) => call ?? brick
);

export function setCallMicGate(value: CallMicGate | undefined): void {
    gate.set(value);
}

const isWithACall = (value: CallMicGate | undefined): boolean => value?.owner === "bot" || value?.owner === "private";

/** Whether a call has the microphone right now. */
export function callHasMicrophone(): boolean {
    return isWithACall(get(callMicGate));
}

/** Calls back each time the microphone leaves a call, with a Brick or a friend, for the people around. */
export function onCallLettingGoOfMicrophone(callback: () => void): () => void {
    let withTheCall = false;
    return callMicGate.subscribe((value) => {
        const wasWithTheCall = withTheCall;
        withTheCall = isWithACall(value);
        if (wasWithTheCall && !withTheCall) callback();
    });
}

/** Whether this space may carry the person's microphone right now. */
export function microphoneAllowedIn(spaceName: string, value: CallMicGate | undefined): boolean {
    if (value?.owner === "private") return !!value.spaceName && value.spaceName === spaceName && !value.muted;
    if (isPrivateSpace(spaceName)) return false;
    if (!value) return true;
    return spaceName === value.spaceName ? value.owner === "bot" : value.owner === "people";
}

/** The camera is opt-in for a private call and never goes to a Brick. */
export function cameraAllowedIn(spaceName: string, value: CallMicGate | undefined): boolean {
    if (value?.owner === "private") return !!value.spaceName && value.spaceName === spaceName && value.camera;
    if (isPrivateSpace(spaceName)) return false;
    return !value || spaceName !== value.spaceName;
}

/** The microphone state shown to a space's other members: off whenever the gate keeps the microphone out of it. */
export function gatedMicrophoneState(
    spaceName: string,
    requested: Readable<boolean>,
    from: Readable<CallMicGate | undefined> = callMicGate
): Readable<boolean> {
    return derived([requested, from], ([$requested, $gate]) => $requested && microphoneAllowedIn(spaceName, $gate));
}
