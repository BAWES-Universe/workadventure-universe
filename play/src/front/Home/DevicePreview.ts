import { get } from "svelte/store";
import { localUserStore } from "../Connection/LocalUserStore";
import {
    batchGetUserMediaStore,
    requestedCameraDeviceIdStore,
    requestedCameraState,
    requestedMicrophoneDeviceIdStore,
    requestedMicrophoneState,
    speakerSelectedStore,
} from "../Stores/MediaStore";

/** How you look and sound, seen by nobody else: the camera and the microphone opened for a page of settings alone. */
export type DevicesWanted = { camera: boolean; cameraId?: string; microphone: boolean; microphoneId?: string };
type Which = { camera: boolean; microphone: boolean };
/** What was opened. The browser does not allow what is `blocked`; the rest did not open: there is none, or it is in use. */
export type DevicesOpened = { stream: MediaStream; blocked: Which; failed: Which };

function ask(camera: boolean, microphone: boolean, wanted: DevicesWanted): Promise<MediaStream> {
    return navigator.mediaDevices.getUserMedia({
        video: camera && (wanted.cameraId ? { deviceId: wanted.cameraId } : { facingMode: "user" }),
        audio: microphone && (wanted.microphoneId ? { deviceId: wanted.microphoneId } : true),
    });
}

const refused = (error: unknown) => error instanceof DOMException && error.name === "NotAllowedError";

/** Asked for together, so the browser asks once. When one of them can't be had, the other is still opened. */
export async function openDevices(wanted: DevicesWanted): Promise<DevicesOpened> {
    const { camera, microphone } = wanted;
    const none = { camera: false, microphone: false };
    if (!camera && !microphone) return { stream: new MediaStream(), blocked: none, failed: none };
    if (camera && microphone) {
        try {
            return { stream: await ask(true, true, wanted), blocked: none, failed: none };
        } catch (error) {
            console.info("Could not open the camera and the microphone together", error);
        }
    }
    const [picture, sound] = await Promise.allSettled([
        camera ? ask(true, false, wanted) : undefined,
        microphone ? ask(false, true, wanted) : undefined,
    ]);
    const notAllowed = (one: PromiseSettledResult<unknown>) => one.status === "rejected" && refused(one.reason);
    const notOpened = (one: PromiseSettledResult<unknown>) => one.status === "rejected" && !refused(one.reason);
    const tracks = [picture, sound].flatMap((one) =>
        one.status === "fulfilled" && one.value ? one.value.getTracks() : []
    );
    return {
        stream: new MediaStream(tracks),
        blocked: { camera: notAllowed(picture), microphone: notAllowed(sound) },
        failed: { camera: notOpened(picture), microphone: notOpened(sound) },
    };
}

export function closeDevices(stream: MediaStream | undefined): void {
    stream?.getTracks().forEach((track) => track.stop());
}

/** The sound that says someone came, on the speaker that was picked. */
export async function playTestSound(): Promise<void> {
    const sound: HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> } = new Audio(
        `/resources/objects/webrtc-in-${localUserStore.getBubbleSound()}.mp3`
    );
    sound.volume = 0.5;
    const speaker = get(speakerSelectedStore);
    if (speaker) await sound.setSinkId?.(speaker).catch((error) => console.warn("Could not use this speaker", error));
    await sound.play();
}

/** Whether this person ever said on this device how they want to be seen and heard. */
export function devicesWereAsked(): boolean {
    return (
        localUserStore.getPreferredVideoInputDevice() !== undefined &&
        localUserStore.getPreferredAudioInputDevice() !== undefined
    );
}

/** The first time, both are on to begin with, to be turned off before anyone sees or hears them. */
export function startDevicesOn(): void {
    batchGetUserMediaStore.startBatch();
    requestedCameraState.enableWebcam();
    requestedMicrophoneState.enableMicrophone();
    batchGetUserMediaStore.commitChanges();
}

/**
 * Walks in with the devices as the page showed them. One that did not open is off. One that was still opening stays on,
 * and the browser picks it. An empty id is kept too: it says that they were asked.
 */
export function keepDevices(used: { camera?: string; microphone?: string }, notOpened: Which): void {
    if (notOpened.camera) requestedCameraState.disableWebcam();
    if (notOpened.microphone) requestedMicrophoneState.disableMicrophone();
    const camera = get(requestedCameraState) ? used.camera : undefined;
    const microphone = get(requestedMicrophoneState) ? used.microphone : undefined;
    if (camera) requestedCameraDeviceIdStore.set(camera);
    if (microphone) requestedMicrophoneDeviceIdStore.set(microphone);
    localUserStore.setPreferredVideoInputDevice(camera ?? "");
    localUserStore.setPreferredAudioInputDevice(microphone ?? "");
}
