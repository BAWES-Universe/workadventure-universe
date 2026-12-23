<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import {
        backgroundConfigStore,
        backgroundProcessingSupportedStore,
    } from "../../../Stores/BackgroundTransformStore";
    import type { NoiseFilter } from "../../../Stores/NoiseFilterStore";
    import {
        NOISE_FILTERS,
        noiseFilterStore,
        shownNoiseFilterStore,
        strongNoiseFilterStateStore,
        strongNoiseFilterSupported,
        voiceIsolationSupportedStore,
    } from "../../../Stores/NoiseFilterStore";
    import SettingSwitch from "../../Menu/Settings/SettingSwitch.svelte";
    import DeviceCheck from "../DeviceCheck.svelte";
    import DeviceRows from "../DeviceRows.svelte";
    import HomeSheet from "../HomeSheet.svelte";
    import { IconChevronRight } from "@wa-icons";

    /** How you look and sound, which devices do it, and what is done to the picture and the sound. */

    let used: { camera?: string; microphone?: string } = {};
    let devices: MediaDeviceInfo[] = [];
    let away = localUserStore.getCameraPrivacySettings() && localUserStore.getMicrophonePrivacySettings();

    $: words = $LL.home.looks;
    $: noise = $LL.actionbar.noiseFilter;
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
        <DeviceRows {used} {devices} />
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
                    on:click={() =>
                        homeSheetStore.open({
                            kind: "choice",
                            title: words.quietNoise(),
                            options: noiseChoices,
                            value: $shownNoiseFilterStore,
                            onSelect: pickNoise,
                        })}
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
    .more {
        margin: 14px 16px 18px;
    }
    .end {
        flex: none;
        font-size: 13.5px;
    }
</style>
