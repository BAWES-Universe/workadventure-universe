import { get } from "svelte/store";
import { localUserStore } from "../Connection/LocalUserStore";
import { speakerSelectedStore } from "../Stores/MediaStore";

/** How you look and sound, seen by nobody else: the camera and the microphone opened for a page of settings alone. */
export type DevicesWanted = { camera: boolean; cameraId?: string; microphone: boolean; microphoneId?: string };
export type DevicesOpened = { stream: MediaStream; blocked: { camera: boolean; microphone: boolean } };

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
    const blocked = { camera: false, microphone: false };
    if (!camera && !microphone) return { stream: new MediaStream(), blocked };
    try {
        return { stream: await ask(camera, microphone, wanted), blocked };
    } catch (error) {
        if (!camera || !microphone) {
            blocked.camera = camera && refused(error);
            blocked.microphone = microphone && refused(error);
            return { stream: new MediaStream(), blocked };
        }
    }
    const [picture, sound] = await Promise.allSettled([ask(true, false, wanted), ask(false, true, wanted)]);
    blocked.camera = picture.status === "rejected" && refused(picture.reason);
    blocked.microphone = sound.status === "rejected" && refused(sound.reason);
    const tracks = [picture, sound].flatMap((one) => (one.status === "fulfilled" ? one.value.getTracks() : []));
    return { stream: new MediaStream(tracks), blocked };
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
