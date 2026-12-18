import { derived } from "svelte/store";
import { localStreamStore, requestedMicrophoneState } from "../../Stores/MediaStore";
import { voiceChoiceStore } from "./VoiceBots";
import { choiceSpeaksToBot } from "./VoiceMode";

// Observe the outgoing track. Never request audio or change the person's microphone from the voice UI.
export const voiceMicrophoneLive = derived(
    [requestedMicrophoneState, localStreamStore, voiceChoiceStore],
    ([requested, media, choice], set: (live: boolean) => void) => {
        const track = media.type === "success" ? media.stream?.getAudioTracks()[0] : undefined;
        if (!requested || !choiceSpeaksToBot(choice) || !track) {
            set(false);
            return;
        }
        const refresh = () => set(track.enabled && !track.muted && track.readyState === "live");
        refresh();
        const events = ["mute", "unmute", "ended"];
        for (const event of events) track.addEventListener(event, refresh);
        return () => {
            for (const event of events) track.removeEventListener(event, refresh);
        };
    },
    false
);
