<script lang="ts">
    import { fly } from "svelte/transition";
    import { getNavigatorType, isAndroid as isAndroidFct, NavigatorType } from "../../WebRtc/DeviceUtils";
    import { LL } from "../../../i18n/i18n-svelte";
    import { popupStore } from "../../Stores/PopupStore";
    import {
        cameraRetriedStore,
        clearCameraRefused,
        clearMicrophoneRefused,
        resetCameraRetry,
        retryCameraAccess,
    } from "../../Stores/CameraRetryStore";
    import { currentInstallEnvironment } from "../../Install/InstallPlatform";
    import { cameraHelpKindFor } from "../../WebRtc/CameraHelp";
    import CameraBlockedSteps from "./CameraBlockedSteps.svelte";
    import { IconCamera, IconInfoCircle, IconMicrophone } from "@wa-icons";

    /** The first-visit tip: nothing was refused, so no "blocked" wording and no Try again. */
    export let hint = false;

    let isAndroid = isAndroidFct();
    let isFirefox = getNavigatorType() === NavigatorType.firefox;
    let isChrome = getNavigatorType() === NavigatorType.chrome;
    let showDetails = false;
    // iPhone and iPad have no address bar to point at: they get the steps in order, always visible. Computers and
    // Android keep the pictures behind "How to allow".
    // Reactive: the same card is reused in place when it is opened again with another hint value
    const helpKind = cameraHelpKindFor(currentInstallEnvironment());
    $: iosKind = hint || helpKind === "other" ? undefined : helpKind;

    function toggleDetails() {
        showDetails = !showDetails;
    }

    function close() {
        popupStore.removePopup("cameraAccessDenied");
        resetCameraRetry();
        clearCameraRefused();
        // Going on without them: nothing is asked for on the player's behalf later
        clearMicrophoneRefused();
    }
</script>

<!-- Try again asks the browser again; on an iPhone the steps for when it does not ask are always shown. Continue closes. Restyled in the Universe look. -->
<form
    class="helpCameraSettings camera-help u-glass z-[600] self-center mx-auto pointer-events-auto flex flex-col w-[min(380px,calc(100vw-1.5rem))] overflow-hidden rounded-2xl text-white text-sm md:text-base"
    on:submit|preventDefault={close}
    transition:fly={{ y: -50, duration: 500 }}
>
    <section class="flex flex-col items-center gap-3 px-5 pt-5 pb-4 text-center">
        <div class="flex items-center gap-2" aria-hidden="true">
            <span class="camera-help-tile"><IconCamera font-size="20" /></span>
            <span class="camera-help-tile"><IconMicrophone font-size="20" /></span>
        </div>
        <h2 class="u-text-gradient m-0 text-lg font-bold leading-6">
            {iosKind ? $LL.camera.help.iosTitle() : $LL.camera.help.title()}
        </h2>
        <p class="m-0 text-sm leading-5 text-white/70">
            {iosKind ? $LL.camera.help.iosWhy() : $LL.camera.help.why()}
        </p>

        {#if !hint}
            <button
                type="button"
                class="u-cta m-0 flex h-11 w-full items-center justify-center rounded-xl px-4 text-sm font-bold"
                on:click|preventDefault={retryCameraAccess}>{$LL.camera.help.tryAgain()}</button
            >
        {/if}

        {#if iosKind}
            <CameraBlockedSteps kind={iosKind} />
            {#if $cameraRetriedStore}
                <p class="m-0 text-start text-xs leading-5 text-white/70">{$LL.camera.help.tryAgainDone()}</p>
            {/if}
        {:else if showDetails}
            <div class="w-full text-start">
                <p
                    class="m-0 flex items-center gap-2 rounded-xl border border-solid border-danger/40 bg-danger/15 px-3 py-2 text-sm font-semibold text-white"
                >
                    <IconInfoCircle class="shrink-0 text-danger-400" font-size="18" />
                    {$LL.camera.help.permissionDenied()}
                </p>
                <p class="m-0 mt-2 text-xs leading-5 text-white/65">{$LL.camera.help.content()}</p>
                {#if isFirefox}
                    <p class="m-0 mt-1 text-xs leading-5 text-white/65">{$LL.camera.help.firefoxContent()}</p>
                {/if}
                {#if isFirefox || (isChrome && !isAndroid)}
                    <div class="mt-3 max-h-60 overflow-hidden rounded-xl border border-solid border-white/10">
                        <img
                            draggable="false"
                            src={isFirefox ? $LL.camera.help.screen.firefox() : $LL.camera.help.screen.chrome()}
                            alt="help camera setup"
                            class="block w-full"
                        />
                    </div>
                {/if}
            </div>
        {/if}
    </section>
    <section class="flex flex-col gap-2 px-5 pb-5">
        {#if !iosKind}
            <button
                type="button"
                class="u-cta-secondary m-0 flex h-11 w-full items-center justify-center rounded-xl px-4 text-sm font-bold"
                on:click|preventDefault={toggleDetails}>{$LL.camera.enable.howToAllow()}</button
            >
        {/if}
        <button
            type="submit"
            class="m-0 flex h-10 w-full items-center justify-center rounded-xl bg-transparent px-4 text-sm font-semibold text-white/70 hover:bg-white/10 hover:text-white"
            on:click|preventDefault={close}>{$LL.camera.help.continue()}</button
        >
    </section>
</form>

<style>
    .camera-help {
        background: var(--u-surface-bg);
        box-shadow: var(--u-surface-shadow);
    }
    .camera-help-tile {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 2.75rem;
        height: 2.75rem;
        border-radius: 0.875rem;
        color: #fff;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        box-shadow: 0 8px 20px -8px rgba(134, 41, 252, 0.8);
    }
</style>
