<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { playTestSound } from "../../Home/DevicePreview";
    import type { HomeChoice } from "../../Home/HomeSheets";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import {
        requestedCameraDeviceIdStore,
        requestedMicrophoneDeviceIdStore,
        speakerSelectedStore,
    } from "../../Stores/MediaStore";
    import { StringUtils } from "../../Utils/StringUtils";
    import { IconChevronDown, IconMicrophoneOn, IconVideo, IconVolume } from "@wa-icons";

    /** Which camera, microphone and speaker, each to be changed. Under a DeviceCheck, which says what is open. */
    export let used: { camera?: string; microphone?: string };
    export let devices: MediaDeviceInfo[];

    $: words = $LL.home.looks;
    $: enable = $LL.camera.enable;
    $: cameras = named(devices, "videoinput");
    $: microphones = named(devices, "audioinput");
    $: speakers = named(devices, "audiooutput");
    $: camera = (used.camera ?? $requestedCameraDeviceIdStore) || cameras[0]?.value;
    $: microphone = (used.microphone ?? $requestedMicrophoneDeviceIdStore) || microphones[0]?.value;
    $: speaker = $speakerSelectedStore || speakers[0]?.value;

    function named(all: MediaDeviceInfo[], kind: MediaDeviceKind): HomeChoice[] {
        return all
            .filter((device) => device.kind === kind && device.label !== "")
            .map(({ deviceId, label }) => ({ value: deviceId, label: StringUtils.normalizeDeviceName(label) }));
    }

    const nameOf = (options: HomeChoice[], id: string | undefined, none: string) =>
        options.find(({ value }) => value === id)?.label ?? options[0]?.label ?? none;

    function pickOne(title: string, options: HomeChoice[], value: string | undefined, onSelect: (id: string) => void) {
        homeSheetStore.open({ kind: "choice", title, options, value: value ?? "", onSelect });
    }

    function pickCamera(id: string) {
        requestedCameraDeviceIdStore.set(id);
        localUserStore.setPreferredVideoInputDevice(id);
    }
    function pickMicrophone(id: string) {
        requestedMicrophoneDeviceIdStore.set(id);
        localUserStore.setPreferredAudioInputDevice(id);
    }
    function pickSpeaker(id: string) {
        speakerSelectedStore.set(id);
        localUserStore.setSpeakerDeviceId(id);
        test();
    }
    function test() {
        playTestSound().catch((error: unknown) => console.error(error));
    }
</script>

<div class="uh-box">
    <button
        type="button"
        class="uh-row k"
        disabled={cameras.length === 0}
        data-testid="deviceCamera"
        on:click={() => pickOne(enable.camera(), cameras, camera, pickCamera)}
    >
        <IconVideo font-size="22" />
        <span class="uh-grow">
            <span class="uh-t2">{enable.camera()}</span>
            <span class="uh-t1">{nameOf(cameras, camera, enable.noDevice())}</span>
        </span>
        <IconChevronDown font-size="18" />
    </button>
    <button
        type="button"
        class="uh-row k"
        disabled={microphones.length === 0}
        data-testid="deviceMicrophone"
        on:click={() => pickOne(enable.microphone(), microphones, microphone, pickMicrophone)}
    >
        <IconMicrophoneOn font-size="22" />
        <span class="uh-grow">
            <span class="uh-t2">{enable.microphone()}</span>
            <span class="uh-t1">{nameOf(microphones, microphone, enable.noDevice())}</span>
        </span>
        <IconChevronDown font-size="18" />
    </button>
    <div class="uh-row k">
        <IconVolume font-size="22" />
        <button
            type="button"
            class="uh-grow speaker"
            disabled={speakers.length === 0}
            data-testid="deviceSpeaker"
            on:click={() => pickOne(enable.speaker(), speakers, speaker, pickSpeaker)}
        >
            <span class="uh-t2">{enable.speaker()}</span>
            <span class="uh-t1">{nameOf(speakers, speaker, words.thisDevice())}</span>
        </button>
        <button type="button" class="uh-sec s" data-testid="deviceTest" on:click={test}>{words.test()}</button>
    </div>
</div>

<style>
    .uh-t1,
    .uh-t2 {
        display: block;
    }
    .uh-t1 {
        font-weight: 500;
    }
    .speaker {
        min-height: 44px;
    }
</style>
