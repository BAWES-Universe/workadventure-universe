<script lang="ts">
    import { fly } from "svelte/transition";
    import { clickOutside } from "svelte-outside";
    import { createEventDispatcher, onDestroy, onMount, tick } from "svelte";
    import {
        cameraListStore,
        localStreamStore,
        microphoneListStore,
        requestedCameraDeviceIdStore,
        requestedCameraState,
        requestedMicrophoneDeviceIdStore,
        requestedMicrophoneState,
        speakerListStore,
        speakerSelectedStore,
        silentStore,
        usedCameraDeviceIdStore,
        usedMicrophoneDeviceIdStore,
    } from "../../Stores/MediaStore";

    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { StringUtils } from "../../Utils/StringUtils";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { LL } from "../../../i18n/i18n-svelte";
    import { backgroundProcessingEnabledStore } from "../../Stores/BackgroundTransformStore";
    import { newDeviceTagsStore } from "../../Stores/NewDeviceStore";
    import { editCameraAndMicrophone } from "./MenuIcons/ProfileActions";
    import BackgroundPanel from "./BackgroundPanel.svelte";
    import NoiseFilterChoice from "./NoiseFilterChoice.svelte";
    import { IconCamera, IconMicrophoneOn, IconHeadphones, IconCheck } from "@wa-icons";

    export let mediaSettingsDisplayed = false;

    let deviceList: HTMLDivElement;

    // Opened by "Choose device" on the new device card: scroll to the first new device, with the row above it still
    // showing, so the new ones fill the list. The NEW tags last until the list closes.
    onMount(async () => {
        if ($newDeviceTagsStore.size === 0) return;
        await tick();
        const row = deviceList?.querySelector<HTMLElement>("[data-new-device]")?.closest<HTMLElement>(".device-row");
        const panel = row?.closest<HTMLElement>('[role="tabpanel"]');
        if (!row || !panel) return;
        panel.scrollTop += row.getBoundingClientRect().top - panel.getBoundingClientRect().top - row.offsetHeight;
    });
    onDestroy(() => newDeviceTagsStore.set(new Set()));

    let tab: "devices" | "background" = "devices";

    function showTab(newTab: "devices" | "background") {
        if (newTab === "background" && tab !== "background") {
            analyticsClient.openBackgroundSettings();
        }
        tab = newTab;
    }

    const dispatch = createEventDispatcher<{
        close: void;
    }>();

    // iOS names a kind of device only once the page has opened it, and phones keep the microphone closed while nobody
    // is near: until then the list has one microphone with no name or id. It shows as the default one, in use, instead
    // of a blank row, and the real name replaces it when the microphone opens. When the browser refused the camera or
    // microphone, nothing is in use, so it gets no check.
    function deviceName(device: MediaDeviceInfo, fallback: string): string {
        return StringUtils.normalizeDeviceName(device.label) || fallback;
    }

    $: streamFailed = $localStreamStore.type === "error";

    function isInUse(
        device: MediaDeviceInfo,
        usedDeviceId: string | undefined,
        list: MediaDeviceInfo[],
        streamFailed: boolean
    ): boolean {
        return usedDeviceId === device.deviceId || (device.label === "" && list.length === 1 && !streamFailed);
    }

    function selectCamera(deviceId: string) {
        // A device with no id yet cannot be asked for.
        if (deviceId === "") return;
        requestedCameraDeviceIdStore.set(deviceId);
        localUserStore.setPreferredVideoInputDevice(deviceId);
        mediaSettingsDisplayed = false;
    }

    function selectMicrophone(deviceId: string) {
        if (deviceId === "") return;
        requestedMicrophoneDeviceIdStore.set(deviceId);
        localUserStore.setPreferredAudioInputDevice(deviceId);
        //microphoneActive = false;
    }

    function selectSpeaker(deviceId: string) {
        if (deviceId === "") return;
        localUserStore.setSpeakerDeviceId(deviceId);
        speakerSelectedStore.set(deviceId);
    }

    function cameraClick(): void {
        if ($silentStore) return;
        if ($requestedCameraState === true) {
            requestedCameraState.disableWebcam();
        } else {
            requestedCameraState.enableWebcam();
        }
    }

    function openEnableCameraScene() {
        mediaSettingsDisplayed = false;
        editCameraAndMicrophone();
    }

    function microphoneClick(): void {
        if ($silentStore) return;
        if ($requestedMicrophoneState === true) {
            requestedMicrophoneState.disableMicrophone();
        } else {
            requestedMicrophoneState.enableMicrophone();
        }
    }
</script>

<!-- Same box as before: 256px wide, under the mic and camera on desktop and above them on phones, centred on them.
     The height cap now includes the footer, so a long list on a phone no longer pushes the top off screen.
     Only the inside is in Universe style: the raised ink surface, violet eyebrows, 40px rows (48px on phones), our
     purple for the device in use, and gradient buttons to turn the camera or microphone back on. -->
<div
    class="device-list absolute top-20 bottom-auto mobile:top-auto mobile:bottom-20 start-1/2 transform -translate-x-1/2 text-white rounded-2xl w-64 overflow-hidden flex flex-col after:content-[''] after:absolute after:z-0 after:w-full after:bg-transparent after:h-full after:-top-4 after:-start-0 transition-all"
    in:fly={{ y: 40, duration: 150 }}
    use:clickOutside={() => dispatch("close")}
    bind:this={deviceList}
>
    <!-- Devices | Background: pill tabs in the same violet as the selected device. The dot means an effect is on. -->
    <div class="tabs relative z-10 mx-1.5 mt-1.5" role="tablist">
        <button
            type="button"
            role="tab"
            aria-selected={tab === "devices"}
            class:on={tab === "devices"}
            on:click|stopPropagation={() => showTab("devices")}>{$LL.camera.backgroundEffects.devicesTab()}</button
        >
        <button
            type="button"
            role="tab"
            aria-selected={tab === "background"}
            class:on={tab === "background"}
            data-testid="background-tab"
            on:click|stopPropagation={() => showTab("background")}
        >
            {$LL.camera.backgroundEffects.backgroundTab()}
            {#if $backgroundProcessingEnabledStore}<span class="tab-dot" />{/if}
        </button>
    </div>
    {#if tab === "background"}
        <div
            class="relative z-10 flex flex-col min-h-0 flex-1 overflow-auto px-1.5 pt-2 pb-1 *:shrink-0"
            role="tabpanel"
        >
            <BackgroundPanel />
        </div>
    {:else}
        <div
            class="relative z-10 flex flex-col min-h-0 flex-1 overflow-auto px-1.5 pt-2 pb-1 *:shrink-0"
            role="tabpanel"
        >
            <div class="u-eyebrow px-2 py-1.5">{$LL.actionbar.subtitle.camera()}</div>
            {#if $silentStore == false && $requestedCameraState && $cameraListStore && $cameraListStore.length > 0}
                {#each $cameraListStore as camera, index (index)}
                    <button
                        type="button"
                        class="device-row group min-h-10 mobile:min-h-12"
                        class:selected={isInUse(camera, $usedCameraDeviceIdStore, $cameraListStore, streamFailed)}
                        aria-pressed={isInUse(camera, $usedCameraDeviceIdStore, $cameraListStore, streamFailed)}
                        title={deviceName(camera, $LL.actionbar.camera.defaultDevice())}
                        on:click|stopPropagation|preventDefault={() => {
                            analyticsClient.selectCamera();
                            selectCamera(camera.deviceId);
                        }}
                    >
                        <span class="device-tile"><IconCamera font-size="16" /></span>
                        <span class="device-name" class:wrap={$newDeviceTagsStore.has(camera.deviceId)}
                            >{deviceName(camera, $LL.actionbar.camera.defaultDevice())}</span
                        >
                        {#if $newDeviceTagsStore.has(camera.deviceId)}
                            <span class="new-tag u-count u-badge" data-new-device>{$LL.camera.newDevice.newTag()}</span>
                        {/if}
                        {#if isInUse(camera, $usedCameraDeviceIdStore, $cameraListStore, streamFailed)}
                            <IconCheck font-size="16" class="shrink-0 text-[#c4b5fd]" />
                        {/if}
                    </button>
                {/each}
            {:else}
                <div class="device-off">
                    <span class="device-off-dot" />
                    {#if $cameraListStore == undefined || $cameraListStore.length == 0}
                        {$LL.actionbar.camera.noDevices()}
                    {:else}
                        {$LL.actionbar.camera.disabled()}
                    {/if}
                </div>
                {#if $silentStore == false && $requestedCameraState == false}
                    <button
                        type="button"
                        class="u-cta flex items-center justify-center h-10 mobile:h-12 mx-1 mb-1 rounded-xl text-sm font-bold"
                        on:click={() => analyticsClient.camera()}
                        on:click={cameraClick}
                    >
                        {$LL.actionbar.camera.activate()}
                    </button>
                {/if}
            {/if}
            <div class="h-px bg-white/10 mx-1.5 my-1.5" />
            <div class="u-eyebrow px-2 py-1.5">{$LL.actionbar.subtitle.microphone()}</div>
            {#if $silentStore == false && $requestedMicrophoneState && $microphoneListStore && $microphoneListStore.length > 0}
                {#each $microphoneListStore as microphone, index (index)}
                    <button
                        type="button"
                        class="device-row group min-h-10 mobile:min-h-12"
                        class:selected={isInUse(
                            microphone,
                            $usedMicrophoneDeviceIdStore,
                            $microphoneListStore,
                            streamFailed
                        )}
                        aria-pressed={isInUse(
                            microphone,
                            $usedMicrophoneDeviceIdStore,
                            $microphoneListStore,
                            streamFailed
                        )}
                        title={deviceName(microphone, $LL.actionbar.microphone.defaultDevice())}
                        on:click={() => {
                            analyticsClient.selectMicrophone();
                        }}
                        on:click|stopPropagation|preventDefault={() => selectMicrophone(microphone.deviceId)}
                    >
                        <span class="device-tile"><IconMicrophoneOn font-size="16" /></span>
                        <span class="device-name" class:wrap={$newDeviceTagsStore.has(microphone.deviceId)}
                            >{deviceName(microphone, $LL.actionbar.microphone.defaultDevice())}</span
                        >
                        {#if $newDeviceTagsStore.has(microphone.deviceId)}
                            <span class="new-tag u-count u-badge" data-new-device>{$LL.camera.newDevice.newTag()}</span>
                        {/if}
                        {#if isInUse(microphone, $usedMicrophoneDeviceIdStore, $microphoneListStore, streamFailed)}
                            <IconCheck font-size="16" class="shrink-0 text-[#c4b5fd]" />
                        {/if}
                    </button>
                {/each}
                <NoiseFilterChoice />
            {:else}
                <div class="device-off">
                    <span class="device-off-dot" />
                    {#if $microphoneListStore == undefined || $microphoneListStore.length == 0}
                        {$LL.actionbar.microphone.noDevices()}
                    {:else}
                        {$LL.actionbar.microphone.disabled()}
                    {/if}
                </div>
                {#if $silentStore == false && $requestedMicrophoneState == false}
                    <button
                        type="button"
                        class="u-cta flex items-center justify-center h-10 mobile:h-12 mx-1 mb-1 rounded-xl text-sm font-bold"
                        on:click={() => analyticsClient.microphone()}
                        on:click={microphoneClick}
                    >
                        {$LL.actionbar.microphone.activate()}
                    </button>
                {/if}
            {/if}
            {#if $speakerListStore !== undefined}
                <div class="h-px bg-white/10 mx-1.5 my-1.5" />
                <div class="u-eyebrow px-2 py-1.5">{$LL.actionbar.subtitle.speaker()}</div>
            {/if}
            {#if $speakerSelectedStore != undefined && $speakerListStore && $speakerListStore.length > 0}
                {#each $speakerListStore as speaker, index (index)}
                    <button
                        type="button"
                        class="device-row group min-h-10 mobile:min-h-12"
                        class:selected={isInUse(speaker, $speakerSelectedStore, $speakerListStore, streamFailed)}
                        aria-pressed={isInUse(speaker, $speakerSelectedStore, $speakerListStore, streamFailed)}
                        title={deviceName(speaker, $LL.actionbar.speaker.defaultDevice())}
                        on:click={() => {
                            analyticsClient.selectSpeaker();
                        }}
                        on:click|stopPropagation|preventDefault={() => selectSpeaker(speaker.deviceId)}
                    >
                        <span class="device-tile"><IconHeadphones font-size="16" /></span>
                        <span class="device-name" class:wrap={$newDeviceTagsStore.has(speaker.deviceId)}
                            >{deviceName(speaker, $LL.actionbar.speaker.defaultDevice())}</span
                        >
                        {#if $newDeviceTagsStore.has(speaker.deviceId)}
                            <span class="new-tag u-count u-badge" data-new-device>{$LL.camera.newDevice.newTag()}</span>
                        {/if}
                        {#if isInUse(speaker, $speakerSelectedStore, $speakerListStore, streamFailed)}
                            <IconCheck font-size="16" class="shrink-0 text-[#c4b5fd]" />
                        {/if}
                    </button>
                {/each}
            {:else if $speakerListStore !== undefined}
                <div class="device-off">
                    {#if $speakerListStore.length === 0}
                        {$LL.actionbar.speaker.noDevices()}
                    {:else}
                        {$LL.actionbar.speaker.disabled()}
                    {/if}
                </div>
            {/if}
        </div>
    {/if}
    <div class="relative z-10 flex shrink-0 gap-2 p-2.5 border-t border-white/5">
        <button
            type="button"
            class="u-cta-secondary flex-1 flex items-center justify-center h-[38px] mobile:h-12 rounded-xl text-[13px] font-bold text-nowrap"
            on:click={openEnableCameraScene}>{$LL.actionbar.test()}</button
        >
        <button
            type="button"
            class="flex-1 flex items-center justify-center h-[38px] mobile:h-12 rounded-xl text-[13px] font-bold text-white/70 hover:text-white hover:bg-white/5 transition-colors"
            on:click|stopPropagation|preventDefault={() => dispatch("close")}
        >
            {$LL.actionbar.close()}
        </button>
    </div>
</div>

<style>
    .device-list {
        max-height: calc(100vh - 160px);
        background: var(--u-surface-bg);
        box-shadow: var(--u-surface-shadow);
        backdrop-filter: blur(18px) saturate(140%);
        -webkit-backdrop-filter: blur(18px) saturate(140%);
    }
    .device-list button {
        font-family: inherit;
    }
    /* Over the pill of the home on a phone, which stands higher than the bar did: its tabs stay on the screen. */
    @media (max-height: 960px) and (max-width: 480px) and (pointer: coarse) {
        :global(.uh-hw) .device-list {
            max-height: calc(100dvh - 190px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
        }
    }
    /* On a phone held sideways it may use the height there is. */
    @media (max-height: 480px) and (max-width: 960px) and (pointer: coarse) {
        :global(.uh-hw) .device-list {
            max-height: calc(100dvh - 104px - env(safe-area-inset-bottom, 0px));
        }
    }
    .tabs {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 3px;
        padding: 3px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .tabs button {
        height: 34px;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        border: 1px solid transparent;
        border-radius: 9999px;
        font-size: 13px;
        font-weight: 700;
        color: rgba(255, 255, 255, 0.62);
        cursor: pointer;
        transition: background-color 150ms ease, color 150ms ease;
    }
    .tabs button:hover:not(.on) {
        color: #fff;
        background: rgba(255, 255, 255, 0.05);
    }
    .tabs button:focus-visible {
        outline: 2px solid rgba(196, 181, 253, 0.9);
        outline-offset: -2px;
    }
    .tabs button.on {
        background: rgba(134, 41, 252, 0.2);
        border-color: rgba(167, 139, 250, 0.45);
        color: #fff;
    }
    .tab-dot {
        width: 7px;
        height: 7px;
        border-radius: 9999px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        box-shadow: 0 0 0 2px rgba(134, 41, 252, 0.3);
    }
    .device-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        width: 100%;
        margin-bottom: 2px;
        padding: 0 0.5rem 0 0.375rem;
        border: 1px solid transparent;
        border-radius: 0.75rem;
        font-size: 0.875rem;
        text-align: start;
        color: rgba(255, 255, 255, 0.85);
        cursor: pointer;
        transition: background-color 150ms ease, border-color 150ms ease;
    }
    .device-row:hover {
        background: rgba(255, 255, 255, 0.06);
        color: #fff;
    }
    .device-row:focus-visible {
        outline: 2px solid rgba(196, 181, 253, 0.9);
        outline-offset: -2px;
    }
    .device-row.selected {
        background: rgba(134, 41, 252, 0.16);
        border-color: rgba(167, 139, 250, 0.45);
        color: #fff;
        font-weight: 700;
    }
    .device-tile {
        flex: none;
        display: grid;
        place-items: center;
        width: 1.75rem;
        height: 1.75rem;
        border-radius: 0.5625rem;
        opacity: 0.55;
    }
    .device-row.selected .device-tile {
        opacity: 1;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        box-shadow: 0 4px 12px -4px rgba(134, 41, 252, 0.8);
    }
    .device-name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    /* A new device's name may take two lines: virtual devices differ only at the end ("SteelSeries Sonar - Chat",
       "- Game"), which the tag would otherwise cut off. */
    .device-name.wrap {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        white-space: normal;
        line-height: 1.25;
        margin: 0.375rem 0;
    }
    /* NEW on a device "Choose device" opened the list for: only a tag on the right, the row keeps its look. */
    .new-tag {
        flex: none;
        height: 1.125rem;
        padding: 0 0.4rem;
        font-size: 10px;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: #fff;
    }
    .device-off {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        padding: 0.125rem 0.5rem 0.5rem;
        font-size: 0.8125rem;
        color: rgba(255, 255, 255, 0.75);
    }
    .device-off-dot {
        flex: none;
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 999px;
        background: #e96d51;
        box-shadow: 0 0 0 3px rgba(233, 109, 81, 0.2);
    }
</style>
