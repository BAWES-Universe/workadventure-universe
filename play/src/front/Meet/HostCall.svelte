<script lang="ts">
    import { onDestroy } from "svelte";
    import { get } from "svelte/store";
    import LL from "../../i18n/i18n-svelte";
    import { chatVisibilityStore } from "../Stores/ChatStore";
    import { requestedMicrophoneState } from "../Stores/MediaStore";
    import { inPrivateCallStore } from "../Stores/PrivateCallStore";
    import { requestedScreenSharingState } from "../Stores/ScreenSharingStore";
    import CallScreen from "./CallScreen.svelte";
    import type { HostMeet } from "./hostMeetStore";
    import { hostMeetStore } from "./hostMeetStore";
    import { hostMeetApi } from "./hostMeetApi";
    import { createHostFlow } from "./HostFlow";
    import { MeetRoom } from "./MeetRoom";

    /** The host's call screen, over the game. While it is open, the map gets nothing from this person. */
    export let call: HostMeet;

    // Their microphone as they had it in the game, read before the game's own is turned off. The camera starts off.
    const meet = new MeetRoom({
        microphone: get(requestedMicrophoneState),
        camera: false,
        onDisconnected: () => flow.checkNow(),
    });
    requestedScreenSharingState.disableScreenSharing();
    inPrivateCallStore.set(true);
    // The chat sits above this layer: it closes, so the call has the whole screen
    chatVisibilityStore.set(false);

    const flow = createHostFlow({
        api: hostMeetApi,
        code: call.code,
        usePass: (pass) => {
            meet.use(pass).catch((error) => console.error(error));
        },
        epoch: () => meet.epoch,
        onEnded: () => hostMeetStore.set(undefined),
    });
    const state = flow.state;
    flow.start();

    let copied = false;
    let copiedTimer: ReturnType<typeof setTimeout> | undefined;

    function copy() {
        navigator.clipboard
            .writeText(call.link)
            .then(() => {
                copied = true;
                if (copiedTimer) clearTimeout(copiedTimer);
                copiedTimer = setTimeout(() => (copied = false), 3000);
            })
            .catch((error) => console.error("Could not copy the call link", error));
    }

    function share() {
        if (typeof navigator.share !== "function") {
            copy();
            return;
        }
        navigator.share({ url: call.link }).catch((error: unknown) => {
            if (error instanceof DOMException && error.name === "AbortError") return;
            copy();
        });
    }

    onDestroy(() => {
        // The call itself goes on until the red button, or until the server finds its host gone
        flow.destroy();
        meet.close();
        inPrivateCallStore.set(false);
        if (copiedTimer) clearTimeout(copiedTimer);
    });
</script>

<CallScreen
    {meet}
    subtitle={$LL.meet.onlyYouLetIn()}
    hangUpLabel={$LL.meet.endCall()}
    onHangUp={() => flow.end()}
    onShare={share}
    waiting={$state.waiting}
    onAdmit={flow.admit}
    onDecline={flow.decline}
    onDeclineAll={flow.declineAll}
    onRemove={flow.remove}
    notice={$state.endFailed
        ? $LL.meet.endFailed()
        : $state.outOfTouch
        ? $LL.meet.outOfTouch()
        : $state.refusal === "full"
        ? $LL.meet.fullTitle()
        : copied
        ? $LL.meet.linkCopied()
        : undefined}
/>
