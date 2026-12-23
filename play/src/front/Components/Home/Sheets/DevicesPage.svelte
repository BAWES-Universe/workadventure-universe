<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { playTestSound } from "../../../Home/DevicePreview";
    import type { HomeChoice } from "../../../Home/HomeSheets";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import {
        backgroundConfigStore,
        backgroundProcessingSupportedStore,
    } from "../../../Stores/BackgroundTransformStore";
    import {
        requestedCameraDeviceIdStore,
        requestedMicrophoneDeviceIdStore,
        speakerSelectedStore,
    } from "../../../Stores/MediaStore";
    import type { NoiseFilter } from "../../../Stores/NoiseFilterStore";
    import {
        NOISE_FILTERS,
        noiseFilterStore,
        shownNoiseFilterStore,
        strongNoiseFilterStateStore,
        strongNoiseFilterSupported,
        voiceIsolationSupportedStore,
    } from "../../../Stores/NoiseFilterStore";
    import { StringUtils } from "../../../Utils/StringUtils";
    import SettingSwitch from "../../Menu/Settings/SettingSwitch.svelte";
    import DeviceCheck from "../DeviceCheck.svelte";
    import HomeSheet from "../HomeSheet.svelte";
    import { IconChevronDown, IconChevronRight, IconMicrophoneOn, IconVideo, IconVolume } from "@wa-icons";

    /** How you look and sound, which devices do it, and what is done to the picture and the sound. */

    let used: { camera?: string; microphone?: string } = {};
    let devices: MediaDeviceInfo[] = [];
    let away = localUserStore.getCameraPrivacySettings() && localUserStore.getMicrophonePrivacySettings();

    $: words = $LL.home.looks;
    $: enable = $LL.camera.enable;
    $: noise = $LL.actionbar.noiseFilter;
    $: cameras = named(devices, "videoinput");
    $: microphones = named(devices, "audioinput");
    $: speakers = named(devices, "audiooutput");
    $: camera = (used.camera ?? $requestedCameraDeviceIdStore) || cameras[0]?.value;
    $: microphone = (used.microphone ?? $requestedMicrophoneDeviceIdStore) || microphones[0]?.value;
    $: speaker = $speakerSelectedStore || speakers[0]?.value;
    $: noiseChoices = NOISE_FILTERS.filter(
        (filter) =>
            filter === "standard" || (filter === "strong" ? strongNoiseFilterSupported : $voiceIsolationSupportedStore)
    ).map((filter) => ({
        value: filter,
        label: noise[filter](),
        hint:
            filter === "strong"
                ? noise.strongHint()
                : filter === "voiceOnly"
                ? noise.voiceOnlyHint()
                : noise.standardHint(),
    }));
    $: background =
        $backgroundConfigStore.mode === "none"
            ? words.backgroundNone()
            : $backgroundConfigStore.mode === "blur"
            ? words.backgroundBlur()
            : words.backgroundPicture();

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
    function pickNoise(value: string) {
        // A new choice clears the "couldn't start" line.
        strongNoiseFilterStateStore.update((state) => (state === "failed" ? "off" : state));
        noiseFilterStore.set(value as NoiseFilter);
    }
    function keepOn() {
        analyticsClient.settingCamera(away ? "true" : "false");
        analyticsClient.settingMicrophone(away ? "true" : "false");
        localUserStore.setCameraPrivacySettings(away);
        localUserStore.setMicrophonePrivacySettings(away);
    }
</script>

<HomeSheet label={$LL.home.settings.devices()} title={$LL.home.settings.devices()} page>
    <div class="uh-scroll">
        <div class="picture"><DeviceCheck bind:used bind:devices /></div>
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
        <div class="uh-box more">
            <SettingSwitch
                id="keep-on-away"
                label={words.keepOn()}
                hint={words.keepOnHint()}
                bind:checked={away}
                onChange={keepOn}
            />
            {#if noiseChoices.length > 1}
                <button
                    type="button"
                    class="uh-row k"
                    data-testid="deviceNoise"
                    on:click={() => pickOne(words.quietNoise(), noiseChoices, $shownNoiseFilterStore, pickNoise)}
                >
                    <span class="uh-grow">
                        <span class="uh-t1">{words.quietNoise()}</span>
                        {#if $strongNoiseFilterStateStore === "starting"}
                            <span class="uh-t2">{noise.gettingReady()}</span>
                        {:else if $strongNoiseFilterStateStore === "failed" && $shownNoiseFilterStore === "standard"}
                            <span class="uh-t2 uh-bad">{noise.failed()}</span>
                        {/if}
                    </span>
                    <span class="uh-mut end">{noise[$shownNoiseFilterStore]()}</span>
                    <IconChevronRight font-size="18" class="rtl:-scale-x-100" />
                </button>
            {/if}
            {#if $backgroundProcessingSupportedStore}
                <button
                    type="button"
                    class="uh-row k"
                    data-testid="deviceBackground"
                    on:click={() => {
                        analyticsClient.openBackgroundSettings();
                        homeSheetStore.open({ kind: "background" });
                    }}
                >
                    <span class="uh-grow uh-t1">{words.background()}</span>
                    <span class="uh-mut end">{background}</span>
                    <IconChevronRight font-size="18" class="rtl:-scale-x-100" />
                </button>
            {/if}
        </div>
    </div>
</HomeSheet>

<style>
    .picture {
        padding: 4px 16px 14px;
    }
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
    .more {
        margin: 14px 16px 18px;
    }
    .end {
        flex: none;
        font-size: 13.5px;
    }
</style>
