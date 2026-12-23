import type { LocalTrack, RemoteTrack } from "livekit-client";

type Track = LocalTrack | RemoteTrack;

/** Shows a video track in the element it is put on, and lets go of it when the tile goes or the track changes. */
export function attachTrack(element: HTMLVideoElement, track: Track) {
    let shown = track;
    shown.attach(element);
    return {
        update(next: Track) {
            if (next === shown) return;
            shown.detach(element);
            shown = next;
            shown.attach(element);
        },
        destroy() {
            shown.detach(element);
        },
    };
}
