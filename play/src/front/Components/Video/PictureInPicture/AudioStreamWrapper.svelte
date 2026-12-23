<script lang="ts">
    import { selectDefaultSpeaker, speakerSelectedStore } from "../../../Stores/MediaStore";
    import { userActivationManager } from "../../../Stores/UserActivationStore";
    import type { VideoBox } from "../../../Space/Space";
    import { silencedVoiceBotsStore, voiceBotSpaceUserIdsStore } from "../../../Chat/Bots/VoiceBots";
    import { liveBroadcastersStore, nearbyTalkVolumeStore } from "../../../Stores/LiveBroadcastersStore";
    import { playedVolume } from "../../Broadcast/nearbyTalk";
    import AudioStream from "./AudioStream.svelte";

    export let videoBox: VideoBox;
    const streamable = videoBox.streamable;

    // A voice bot's sound: it does not play when we chose not to hear bots (text only, or speak and read), and the
    // Voice button is told when the browser will not start it.
    $: botSpaceUserId =
        $streamable?.spaceUserId && $voiceBotSpaceUserIdsStore.has($streamable.spaceUserId)
            ? $streamable.spaceUserId
            : undefined;
    $: silenced = botSpaceUserId !== undefined && $silencedVoiceBotsStore.has(botSpaceUserId);

    // While someone broadcasts, nearby talk plays quieter; the slider on their tile keeps what was chosen there.
    $: volume = $streamable
        ? playedVolume(videoBox, $streamable.volume, liveBroadcastersStore, nearbyTalkVolumeStore)
        : undefined;
</script>

{#if $streamable && ($streamable?.media.type === "webrtc" || $streamable?.media.type === "livekit") && !$streamable.muteAudio && !silenced}
    {#await userActivationManager.waitForUserActivation()}
        <!-- waiting for user activation -->
    {:then value}
        {#if $streamable.media.streamStore && volume}
            <AudioStream
                streamStore={$streamable.media.streamStore}
                {volume}
                outputDeviceId={$speakerSelectedStore}
                isBlocked={$streamable.media.isBlocked}
                voiceBotSpaceUserId={botSpaceUserId}
                on:selectOutputAudioDeviceError={() => selectDefaultSpeaker()}
            />
        {/if}
    {/await}
{/if}
