<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import type { DevicesWanted } from "../../Home/DevicePreview";
    import { closeDevices, openDevices } from "../../Home/DevicePreview";
    import { currentInstallEnvironment } from "../../Install/InstallPlatform";
    import { SoundMeter } from "../../Phaser/Components/SoundMeter";
    import { cameraRetriedStore } from "../../Stores/CameraRetryStore";
    import { showHelpCameraSettings } from "../../Stores/HelpSettingsStore";
    import {
        localStreamStore,
        requestedCameraDeviceIdStore,
        requestedCameraState,
        requestedMicrophoneDeviceIdStore,
        requestedMicrophoneState,
    } from "../../Stores/MediaStore";
    import { popupStore } from "../../Stores/PopupStore";
    import { cameraHelpKindFor } from "../../WebRtc/CameraHelp";
    import MyWoka from "../Join/MyWoka.svelte";
    import { srcObject } from "../Video/utils";
    import { IconMicrophoneOff, IconMicrophoneOn, IconVideo, IconVideoOff } from "@wa-icons";

    /**
     * How you look and sound, with your camera and microphone to turn on and off. With people around it shows what they
     * get; otherwise it opens them for this alone, and nobody sees or hears it.
     */

    /** What is open right now, for the lists under it. */
    export let used: { camera?: string; microphone?: string } = {};
    export let devices: MediaDeviceInfo[] = [];
    /** What was asked for and did not open. */
    export let notOpened = { camera: false, microphone: false };

    const BARS = 22;
    const helpKind = cameraHelpKindFor(currentInstallEnvironment());

    let own: MediaStream | undefined;
    let blocked = { camera: false, microphone: false };
    let failed = { camera: false, microphone: false };
    let levels: number[] = Array<number>(BARS).fill(0);
    let turn = 0;
    let gone = false;

    $: words = $LL.home.looks;
    $: enable = $LL.camera.enable;
    $: blockedHint =
        helpKind === "ios-app"
            ? enable.blockedHintIosApp()
            : helpKind === "ios-browser"
            ? enable.blockedHintIosBrowser()
            : enable.blockedHint();
    $: shared = $localStreamStore.type === "success" ? $localStreamStore.stream : undefined;
    $: sharedCamera = shared?.getVideoTracks()[0];
    $: sharedMicrophone = shared?.getAudioTracks()[0];
    let wanted: DevicesWanted;
    $: wanted = {
        camera: $requestedCameraState && !sharedCamera,
        cameraId: $requestedCameraDeviceIdStore,
        microphone: $requestedMicrophoneState && !sharedMicrophone,
        microphoneId: $requestedMicrophoneDeviceIdStore,
    };
    $: open(wanted).catch((error: unknown) => console.error(error));
    $: camera = $requestedCameraState ? sharedCamera ?? own?.getVideoTracks()[0] : undefined;
    $: microphone = $requestedMicrophoneState ? sharedMicrophone ?? own?.getAudioTracks()[0] : undefined;
    $: picture = camera && new MediaStream([camera]);
    $: used = { camera: camera?.getSettings().deviceId, microphone: microphone?.getSettings().deviceId };
    $: listen(microphone);

    let asked = "";
    async function open(wanted: DevicesWanted) {
        const key = JSON.stringify(wanted);
        if (key === asked) return;
        asked = key;
        const mine = ++turn;
        closeDevices(own);
        own = undefined;
        const answer = await openDevices(wanted);
        if (gone || mine !== turn) {
            closeDevices(answer.stream);
            return;
        }
        // eslint-disable-next-line require-atomic-updates -- Only the newest turn gets here.
        own = answer.stream;
        blocked = answer.blocked;
        failed = answer.failed;
        notOpened = {
            camera: blocked.camera || failed.camera,
            microphone: blocked.microphone || failed.microphone,
        };
        await readDevices();
    }

    // A browser only tells the names of devices once one of them was allowed.
    async function readDevices() {
        devices = (await navigator.mediaDevices.enumerateDevices()).filter(({ deviceId }) => deviceId !== "");
    }

    let meter: SoundMeter | undefined;
    let measuring: ReturnType<typeof setInterval> | undefined;
    function listen(track: MediaStreamTrack | undefined) {
        clearInterval(measuring);
        meter?.stop();
        meter = undefined;
        if (!track) return;
        const heard = new SoundMeter(new MediaStream([track]));
        meter = heard;
        measuring = setInterval(() => {
            const volumes = heard.getVolume();
            const level = volumes.reduce((sum, volume) => sum + volume, 0) / Math.max(volumes.length, 1) / 200;
            levels = [...levels.slice(1), Math.min(level, 1)];
        }, 70);
    }

    const onChange = () => void readDevices().catch((error: unknown) => console.error(error));
    navigator.mediaDevices?.addEventListener("devicechange", onChange);

    onDestroy(() => {
        gone = true;
        navigator.mediaDevices?.removeEventListener("devicechange", onChange);
        listen(undefined);
        closeDevices(own);
    });

    function toggleCamera() {
        if ($requestedCameraState) requestedCameraState.disableWebcam();
        else requestedCameraState.enableWebcam();
    }
    function toggleMicrophone() {
        if ($requestedMicrophoneState) requestedMicrophoneState.disableMicrophone();
        else requestedMicrophoneState.enableMicrophone();
    }
    // How to allow it, over this page as it is over the room.
    $: help = $popupStore.find(({ uuid }) => uuid === "cameraAccessDenied");
    $: if ($cameraRetriedStore) tryAgain();

    function tryAgain() {
        asked = "";
        open(wanted).catch((error: unknown) => console.error(error));
    }
</script>

<div class="check" data-testid="deviceCheck">
    {#if picture}
        <video use:srcObject={picture} autoplay muted playsinline />
    {:else}
        <div class="instead">
            {#if blocked.camera && $requestedCameraState}
                <IconVideoOff font-size="30" />
                <p class="uh-t1">{enable.cameraBlocked()}</p>
                <p class="uh-t2">{blockedHint}</p>
                <div class="two">
                    <button type="button" class="uh-sec s" on:click={() => showHelpCameraSettings()}
                        >{enable.howToAllow()}</button
                    >
                    <button type="button" class="uh-sec s" on:click={tryAgain}>{enable.tryAgain()}</button>
                </div>
            {:else if $requestedCameraState && !failed.camera}
                <span class="uh-spin" />
            {:else}
                <MyWoka size={96} walking={false} />
                <p class="uh-t2">{$requestedCameraState ? words.cameraNotOpen() : words.cameraOff()}</p>
            {/if}
        </div>
    {/if}
    {#if microphone}
        <div class="bars" aria-hidden="true">
            {#each levels as level, bar (bar)}
                <i style="height: {Math.round(12 + level * 88)}%; opacity: {level > 0.04 ? 1 : 0.35}" />
            {/each}
        </div>
    {/if}
    <div class="buttons">
        <button
            type="button"
            class="uh-ib"
            class:off={!$requestedMicrophoneState || notOpened.microphone}
            aria-pressed={$requestedMicrophoneState}
            aria-label={enable.microphone()}
            data-testid="checkMicrophone"
            on:click={toggleMicrophone}
        >
            {#if $requestedMicrophoneState && !notOpened.microphone}<IconMicrophoneOn font-size="22" />{:else}
                <IconMicrophoneOff font-size="22" />{/if}
        </button>
        {#if !(blocked.camera && $requestedCameraState)}
            <button
                type="button"
                class="uh-ib"
                class:off={!$requestedCameraState || notOpened.camera}
                aria-pressed={$requestedCameraState}
                aria-label={enable.camera()}
                data-testid="checkCamera"
                on:click={toggleCamera}
            >
                {#if $requestedCameraState && !notOpened.camera}<IconVideo font-size="22" />{:else}<IconVideoOff
                        font-size="22"
                    />{/if}
            </button>
        {/if}
    </div>
</div>
{#if blocked.microphone && $requestedMicrophoneState}
    <p class="uh-bad heard" role="status">{enable.microphoneBlocked()} {blockedHint}</p>
{:else if failed.microphone && $requestedMicrophoneState}
    <p class="uh-bad heard" role="status">{words.microphoneNotOpen()}</p>
{/if}
{#if help}
    <div class="help"><svelte:component this={help.component} {...help.props} /></div>
{/if}

<style>
    .check {
        position: relative;
        overflow: hidden;
        aspect-ratio: 16 / 11;
        border-radius: 24px;
        background: linear-gradient(160deg, #3a3460, #221e36);
    }
    /* A phone on its side keeps room under it for the choices. */
    @media (max-height: 500px) {
        .check {
            height: 46dvh;
            max-width: 100%;
            margin-inline: auto;
        }
    }
    video {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        transform: scaleX(-1);
    }
    .instead {
        position: absolute;
        inset: 0 16px 60px;
        display: grid;
        place-content: center;
        justify-items: center;
        gap: 4px;
        text-align: center;
    }
    .instead p {
        white-space: normal;
    }
    .two {
        display: flex;
        gap: 8px;
        margin-top: 6px;
    }
    .bars {
        position: absolute;
        bottom: 20px;
        inset-inline-start: 14px;
        display: flex;
        align-items: center;
        gap: 2px;
        width: 92px;
        height: 28px;
        overflow: hidden;
    }
    .bars i {
        flex: none;
        width: 3px;
        border-radius: 2px;
        background: #6ee7b7;
        transition: height 70ms linear;
    }
    .buttons {
        position: absolute;
        inset: auto 0 12px;
        display: flex;
        justify-content: center;
        gap: 12px;
    }
    .buttons button {
        width: 52px;
        height: 52px;
        border-radius: 26px;
    }
    .buttons button:not(.off) {
        background: rgba(20, 18, 30, 0.82);
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.2);
    }
    .heard {
        margin: 8px 0 0;
    }
    .help {
        position: absolute;
        inset: auto 0 0;
        z-index: 3;
        display: flex;
        justify-content: center;
        padding: 12px;
    }
    /* The smallest phones: what to do about it matters more than the sign over it. */
    @media (max-width: 340px) {
        .instead > :global(svg) {
            display: none;
        }
    }
</style>
