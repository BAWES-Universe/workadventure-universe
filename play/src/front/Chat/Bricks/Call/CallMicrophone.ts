import { get } from "svelte/store";
import { lookingInStore } from "../../../Home/LookIn";
import { requestedMicrophoneState } from "../../../Stores/MediaStore";
import { myMicrophoneStore } from "../../../Stores/MyMediaStore";
import { mediaManager } from "../../../WebRtc/MediaManager";

/**
 * The person's microphone, as a call turns it on and gives it back. Someone who only looks in the room (Home/LookIn.ts)
 * has none until they walk in, whatever they had chosen: a call lends it to them, and their choice stays as it was.
 */
let hadChosenOn = false;

export const callMicrophone = {
    isOn: (): boolean => get(requestedMicrophoneState) && (!get(lookingInStore) || get(myMicrophoneStore)),
    turnOn: (): void => {
        hadChosenOn = get(requestedMicrophoneState);
        if (get(lookingInStore)) mediaManager.enableMyMicrophone();
        requestedMicrophoneState.enableMicrophone();
    },
    turnOff: (): void => {
        if (get(lookingInStore)) mediaManager.disableMyMicrophone();
        if (!hadChosenOn) requestedMicrophoneState.disableMicrophone();
    },
};
