import { derived, type Readable } from "svelte/store";
import { isLiveStreamingStore } from "./IsStreamingStore";
import { inBbbStore, inJitsiStore } from "./MediaStore";

/** Whether this person is talking right now: in a bubble or a meeting. */
export const inConversationStore: Readable<boolean> = derived(
    [isLiveStreamingStore, inJitsiStore, inBbbStore],
    ([$streaming, $jitsi, $bbb]) => $streaming || $jitsi || $bbb
);
