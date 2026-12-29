<script lang="ts">
    import { onMount } from "svelte";
    import { derived } from "svelte/store";
    import { FilterType } from "@workadventure/messages";
    import { locale } from "../../../i18n/i18n-svelte";
    import type { Streamable } from "../../Stores/StreamableCollectionStore";
    import type { SpaceInterface } from "../../Space/SpaceInterface";
    import type { SpaceRegistryInterface } from "../../Space/SpaceRegistry/SpaceRegistryInterface";
    import { gameSceneStore } from "../../Stores/GameSceneStore";
    import { requestedCameraState, requestedMicrophoneState } from "../../Stores/MediaStore";
    import { requestedScreenSharingState } from "../../Stores/ScreenSharingStore";
    import { callConnection } from "../Bricks/Call/CallHost";
    import { clock } from "../Bricks/Call/CallSession";
    import { botCallStore } from "../Bricks/Call/CallStore";
    import { createPrivateMedia, type Link } from "./PrivateMediaSession";
    import { privateCall, leaveCall, toggleCallMute } from "./PrivateCallStore";
    import CallAvatar from "./CallAvatar.svelte";
    import { IconMicrophoneOn, IconMicrophoneOff, IconPhoneOff, IconCamera, IconVideoOff } from "@wa-icons";

    let status: Link = "connecting";
    let speaking = false;
    let now = Date.now();
    let failed = false;

    // Observe the same peer the bubble tile renders, including a replacement after an ICE restart.
    function watch(space: SpaceInterface, ready: (up: boolean) => void, lost: () => void) {
        const peer = derived<typeof space.videoStreamStore, Streamable | undefined>(
            space.videoStreamStore,
            (boxes, set) => {
                const box = Array.from(boxes.values()).find(
                    (item) => item.spaceUser.spaceUserId !== space.mySpaceUserId
                );
                if (box) return box.streamable.subscribe(set);
                set(undefined);
                return undefined;
            }
        );
        let stop: () => void = () => undefined;
        const unwatch = peer.subscribe((stream) => {
            stop();
            speaking = false;
            if (!stream) {
                ready(false);
                return;
            }
            const stopVoice = stream.showVoiceIndicator.subscribe((voice) => (speaking = voice));
            const stopStatus = stream.statusStore.subscribe((state) => ready(state === "connected"));
            stop = () => {
                stopVoice();
                stopStatus();
            };
        });
        const left = space.onLeaveSpace.subscribe(lost);
        return () => {
            unwatch();
            left.unsubscribe();
            stop();
            speaking = false;
        };
    }

    onMount(() => {
        const media = createPrivateMedia<SpaceRegistryInterface, SpaceInterface>({
            microphone: {
                subscribe: requestedMicrophoneState.subscribe,
                set: (on) =>
                    on ? requestedMicrophoneState.enableMicrophone() : requestedMicrophoneState.disableMicrophone(),
            },
            camera: {
                subscribe: requestedCameraState.subscribe,
                set: (on) => (on ? requestedCameraState.enableWebcam() : requestedCameraState.disableWebcam()),
            },
            screen: {
                subscribe: requestedScreenSharingState.subscribe,
                set: (on) =>
                    on
                        ? requestedScreenSharingState.enableScreenSharing()
                        : requestedScreenSharingState.disableScreenSharing(),
            },
            endBrick: () => callConnection.end(),
            endCall: leaveCall,
            toggleMute: toggleCallMute,
            join: (registry, name, signal) =>
                registry.joinSpace(
                    name,
                    FilterType.ALL_USERS,
                    ["cameraState", "microphoneState", "screenSharingState"],
                    signal
                ),
            leave: (registry, space) => registry.leaveSpace(space),
            watch,
            status: (link) => {
                status = link;
                failed = link === "failed";
            },
        });
        const off = derived([privateCall, gameSceneStore], ([call, scene]) => ({ call, scene })).subscribe(
            ({ call, scene }) => media.sync(call, scene?.spaceRegistry)
        );
        const brick = botCallStore.subscribe((call) => {
            if (call?.state.phase === "connecting") media.brickStarted();
        });
        return () => {
            off();
            brick();
            media.destroy();
        };
    });

    // Only tick while drawing the clock.
    const active = derived(privateCall, (call) => call?.phase === "active" || call?.phase === "reconnecting");
    onMount(() => {
        let timer: ReturnType<typeof setInterval> | undefined;
        const off = active.subscribe((live) => {
            clearInterval(timer);
            if (live) {
                now = Date.now();
                timer = setInterval(() => (now = Date.now()), 1000);
            }
        });
        return () => {
            clearInterval(timer);
            off();
        };
    });

    function camera() {
        if ($requestedCameraState) requestedCameraState.disableWebcam();
        else requestedCameraState.enableWebcam();
    }

    $: ar = $locale === "ar-SA";
    $: name = $privateCall?.name ?? "";
    $: title = ar ? `مكالمة خاصة مع ${name}` : `Private call with ${name}`;
    $: line =
        status === "reconnecting" || $privateCall?.phase === "reconnecting"
            ? ar
                ? "جارٍ إعادة الاتصال"
                : "Reconnecting"
            : status === "connecting"
            ? ar
                ? "جارٍ الاتصال"
                : "Connecting"
            : speaking
            ? ar
                ? `${name} يتحدث الآن`
                : `${name} is speaking`
            : "";
</script>

{#if $active && $privateCall}
    <div class="private-bar" role="group" aria-label={title} data-testid="private-call-bar" dir={ar ? "rtl" : "ltr"}>
        <CallAvatar uuid={$privateCall.peerUuid} {name} size={40} />
        <div class="text">
            <strong>{title}</strong>
            <span class="detail">
                <i class:connected={status === "connected"} />
                <bdi dir="ltr">{clock(now - $privateCall.startedAt)}</bdi>
                {#if line} · {line}{/if}
            </span>
        </div>
        <button
            type="button"
            aria-pressed={$privateCall.muted}
            aria-label={ar ? "كتم الميكروفون" : "Mute microphone"}
            on:click={toggleCallMute}
        >
            {#if $privateCall.muted}<IconMicrophoneOff font-size="21" />{:else}<IconMicrophoneOn font-size="21" />{/if}
        </button>
        <button
            class="camera"
            type="button"
            aria-pressed={$requestedCameraState}
            aria-label={ar ? "الكاميرا" : "Camera"}
            on:click={camera}
        >
            {#if $requestedCameraState}<IconCamera font-size="21" />{:else}<IconVideoOff font-size="21" />{/if}
        </button>
        <button class="leave" type="button" aria-label={ar ? "إنهاء المكالمة" : "Leave call"} on:click={leaveCall}>
            <IconPhoneOff font-size="21" />
        </button>
    </div>
{:else if failed && !$privateCall}
    <div class="private-bar" dir={ar ? "rtl" : "ltr"}>
        <span role="status" class="text"
            >{ar ? "تعذّر إعادة الاتصال. انتهت المكالمة." : "Couldn’t reconnect. The call ended."}</span
        >
        <button class="close" type="button" on:click={() => (failed = false)}>{ar ? "إغلاق" : "Close"}</button>
    </div>
{/if}

<style>
    .private-bar {
        position: fixed;
        z-index: 2010;
        inset-inline: 0;
        top: calc(80px + env(safe-area-inset-top, 0px));
        margin-inline: auto;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 8px;
        width: min(640px, calc(100vw - 24px));
        padding: 6px 9px 6px 12px;
        border-radius: 20px;
        color: #fff;
        background: linear-gradient(130deg, #2b263c, #13101ef5);
        box-shadow: inset 0 0 0 1px var(--u-surface-edge), 0 5px 30px #0b08164d;
        pointer-events: auto;
    }
    .text {
        flex: 1;
        min-width: 0;
        font-size: 15px;
        line-height: 1.35;
    }
    strong,
    .detail {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .detail {
        font-size: 13px;
        color: #d3ccdf;
    }
    i {
        display: inline-block;
        width: 8px;
        height: 8px;
        margin-inline-end: 5px;
        background: #f7c76b;
        border-radius: 50%;
    }
    i.connected {
        background: #43df81;
    }
    button {
        display: grid;
        place-items: center;
        min-width: 44px;
        min-height: 44px;
        background: #ffffff15;
        color: white;
        border-radius: 50%;
    }
    button:hover {
        background: #ffffff30;
    }
    button:focus-visible {
        outline: 3px solid #ac9dff;
    }
    .leave {
        background: #ee6d4c;
    }
    .close {
        padding-inline: 12px;
        border-radius: 20px;
    }
    /* Make room directly above the existing tiles. Their screen sharing, audio and walking layout stay intact. */
    :global(body:has([data-testid="private-call-bar"]) #main-layout-main .presentation-layout) {
        padding-block-start: 72px;
        max-width: 656px;
        inset-inline: 0;
        margin-inline: auto;
    }
    @media (max-height: 960px) and (max-width: 480px) and (pointer: coarse),
        (max-height: 480px) and (max-width: 960px) and (pointer: coarse) {
        .private-bar {
            top: calc(12px + env(safe-area-inset-top, 0px));
        }
        /* On phones the game's existing camera and share controls are in the bottom bar. */
        .camera {
            display: none;
        }
    }
</style>
