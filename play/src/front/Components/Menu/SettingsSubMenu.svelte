<script lang="ts">
    import { onDestroy } from "svelte";
    import {
        audioManagerFileStore,
        audioManagerVisibilityStore,
        bubbleSoundStore,
    } from "../../Stores/AudioManagerStore";
    import { LL, locale } from "../../../i18n/i18n-svelte";
    import type { Locales } from "../../../i18n/i18n-types";
    import { displayableLocales, languageName, setCurrentLocale } from "../../Utils/locales";
    import { gameManager } from "../../Phaser/Game/GameManager";

    import type { SettingsSection } from "../../Stores/MenuStore";
    import { SubMenusInterface } from "../../Stores/MenuStore";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { pickLanguage } from "../../Home/Language";
    import { editCameraAndMicrophone } from "../ActionBar/MenuIcons/ProfileActions";
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import {
        PEER_SCREEN_SHARE_LOW_BANDWIDTH,
        PEER_SCREEN_SHARE_RECOMMENDED_BANDWIDTH,
        PEER_VIDEO_LOW_BANDWIDTH,
        PEER_VIDEO_RECOMMENDED_BANDWIDTH,
    } from "../../Enum/EnvironmentVariable";
    import { videoBandwidthStore } from "../../Stores/MediaStore";
    import { screenShareBandwidthStore } from "../../Stores/ScreenSharingStore";
    import { volumeProximityDiscussionStore } from "../../Stores/PeerStore";
    import { friendsEnabledStore, friendsStore } from "../../Chat/Stores/FriendsStore";
    import SettingSection from "./Settings/SettingSection.svelte";
    import SettingSwitch from "./Settings/SettingSwitch.svelte";
    import SettingChoice from "./Settings/SettingChoice.svelte";
    import SettingLink from "./Settings/SettingLink.svelte";
    import FriendsSettings from "./Settings/FriendsSettings.svelte";
    import NotificationsSettings from "./Settings/NotificationsSettings.svelte";
    import { IconBug, IconLanguage, IconMapSearch, IconMute, IconPlayFilled, IconUnMute, IconVideo } from "@wa-icons";

    /**
     * The settings, as pages of plain rows under violet labels, like the profile menu: "general", "sound" (Sound and
     * video) and "notifications". Choices show their value and open underneath; switches are the brand gradient when
     * on. On a computer each page is two columns. The new home keeps every one of them, in boxes, with "privacy" as a
     * page of its own.
     */
    export let section: SettingsSection = "general";
    export let home = false;
    /** The pages a row here opens inside the settings window (Map credits, and Report when the room has it). */
    export let pages: { key: string; label: string }[] = [];
    export let onOpenPage: (key: string) => void = () => {};

    let fullscreen: boolean = localUserStore.getFullscreen();
    let allowPictureInPicture: boolean = localUserStore.getAllowPictureInPicture();
    let blockAudio: boolean = localUserStore.getBlockAudio();
    let forceCowebsiteTrigger: boolean = localUserStore.getForceCowebsiteTrigger();
    let decreaseAudioPlayerVolumeWhileTalking: boolean = localUserStore.getDecreaseAudioPlayerVolumeWhileTalking();
    let disableAnimations: boolean = localUserStore.getDisableAnimations();
    let ignoreFollowRequests: boolean = localUserStore.getIgnoreFollowRequests();
    let valueCameraPrivacySettings = localUserStore.getCameraPrivacySettings();
    let valueMicrophonePrivacySettings = localUserStore.getMicrophonePrivacySettings();

    // Safari on iPhone has no full screen: no row for it there.
    const canFullscreen = typeof document !== "undefined" && document.fullscreenEnabled === true;

    type Quality = "low" | "recommended" | "unlimited";

    function qualityOf(value: number | "unlimited", low: number): Quality {
        return value === "unlimited" ? "unlimited" : value === low ? "low" : "recommended";
    }

    let videoQuality: Quality = qualityOf(localUserStore.getVideoBandwidth(), PEER_VIDEO_LOW_BANDWIDTH);
    let screenShareQuality: Quality = qualityOf(
        localUserStore.getScreenShareBandwidth(),
        PEER_SCREEN_SHARE_LOW_BANDWIDTH
    );

    let volumeProximityDiscussion = localUserStore.getVolumeProximityDiscussion();
    let valueBubbleSound = localUserStore.getBubbleSound();
    const sound = new Audio();

    /** The one choice that is open, if any: opening another closes it. */
    let openChoice: string | undefined = undefined;

    function toggleChoice(id: string) {
        openChoice = openChoice === id ? undefined : id;
    }

    $: qualityOptions = [
        { value: "low", label: $LL.menu.settings.quality.saveData(), hint: $LL.menu.settings.quality.saveDataHint() },
        { value: "recommended", label: $LL.menu.settings.quality.normal() },
        { value: "unlimited", label: $LL.menu.settings.quality.best(), hint: $LL.menu.settings.quality.bestHint() },
    ];

    const localeOptions = displayableLocales.map((displayable) => ({
        value: displayable.id,
        label: `${
            displayable.language
                ? displayable.language.charAt(0).toUpperCase() + displayable.language.slice(1)
                : displayable.id
        } (${displayable.region})`,
    }));

    $: blockedCount = $friendsStore.status === "signedOut" ? 0 : $friendsStore.list?.blocked.length ?? 0;

    $: bubbleSoundOptions = [
        { value: "ding", label: $LL.menu.settings.bubbleSoundOptions.ding() },
        { value: "wobble", label: $LL.menu.settings.bubbleSoundOptions.wobble() },
    ];

    async function selectLocale(value: string) {
        openChoice = undefined;
        await setCurrentLocale(value as Locales);
    }

    function selectVideoQuality(value: string) {
        videoQuality = value as Quality;
        openChoice = undefined;
        videoBandwidthStore.setBandwidth(
            videoQuality === "low"
                ? PEER_VIDEO_LOW_BANDWIDTH
                : videoQuality === "unlimited"
                ? "unlimited"
                : PEER_VIDEO_RECOMMENDED_BANDWIDTH
        );
    }

    function selectScreenShareQuality(value: string) {
        screenShareQuality = value as Quality;
        openChoice = undefined;
        screenShareBandwidthStore.setBandwidth(
            screenShareQuality === "low"
                ? PEER_SCREEN_SHARE_LOW_BANDWIDTH
                : screenShareQuality === "unlimited"
                ? "unlimited"
                : PEER_SCREEN_SHARE_RECOMMENDED_BANDWIDTH
        );
    }

    function changeFullscreen() {
        analyticsClient.settingFullscreen(fullscreen ? "true" : "false");

        if (document.fullscreenElement !== null && !fullscreen) {
            document.exitFullscreen().catch((e) => console.error(e));
        } else if (fullscreen) {
            document.documentElement.requestFullscreen().catch((e) => console.error(e));
        }
        localUserStore.setFullscreen(fullscreen);
    }

    // Leaving full screen with Esc or the browser's own control turns the switch off too.
    function onFullscreenChange() {
        if (document.fullscreenElement === null && fullscreen) {
            fullscreen = false;
            localUserStore.setFullscreen(false);
        }
    }
    document.addEventListener("fullscreenchange", onFullscreenChange);
    onDestroy(() => document.removeEventListener("fullscreenchange", onFullscreenChange));

    function changePictureInPicture() {
        analyticsClient.settingPictureInPicture(allowPictureInPicture ? "true" : "false");
        localUserStore.setAllowPictureInPicture(allowPictureInPicture);
    }

    function changeBlockAudio() {
        if (blockAudio) {
            audioManagerFileStore.unloadAudio();
            audioManagerVisibilityStore.set("disabledBySettings");
        }
        localUserStore.setBlockAudio(blockAudio);
    }

    function changeForceCowebsiteTrigger() {
        analyticsClient.settingAskWebsite(forceCowebsiteTrigger ? "true" : "false");
        localUserStore.setForceCowebsiteTrigger(forceCowebsiteTrigger);
    }

    function changeDecreaseAudioPlayerVolumeWhileTalking() {
        analyticsClient.settingDecreaseAudioVolume(decreaseAudioPlayerVolumeWhileTalking ? "true" : "false");
        localUserStore.setDecreaseAudioPlayerVolumeWhileTalking(decreaseAudioPlayerVolumeWhileTalking);
    }

    function changeDisableAnimations() {
        localUserStore.setDisableAnimations(disableAnimations);
        // No room on screen yet: the next one reads it when it starts.
        const tiles = gameManager.tryGetCurrentGameScene()?.animatedTiles;
        if (disableAnimations) tiles?.pause();
        else tiles?.resume();
    }

    function changeIgnoreFollowRequests() {
        analyticsClient.settingRequestFollow(ignoreFollowRequests ? "true" : "false");
        localUserStore.setIgnoreFollowRequests(ignoreFollowRequests);
    }

    function changeCameraPrivacySettings() {
        analyticsClient.settingCamera(valueCameraPrivacySettings ? "true" : "false");
        localUserStore.setCameraPrivacySettings(valueCameraPrivacySettings);
    }

    function changeMicrophonePrivacySettings() {
        analyticsClient.settingMicrophone(valueMicrophonePrivacySettings ? "true" : "false");
        localUserStore.setMicrophonePrivacySettings(valueMicrophonePrivacySettings);
    }

    function updateVolumeProximityDiscussion() {
        analyticsClient.settingAudioVolume();
        localUserStore.setVolumeProximityDiscussion(volumeProximityDiscussion);
        volumeProximityDiscussionStore.set(volumeProximityDiscussion);
    }

    function selectBubbleSound(value: string) {
        if (value !== "ding" && value !== "wobble") return;
        valueBubbleSound = value;
        openChoice = undefined;
        localUserStore.setBubbleSound(valueBubbleSound);
        bubbleSoundStore.set(valueBubbleSound);
        playBubbleSound();
    }

    function playBubbleSound() {
        sound.src = `/resources/objects/webrtc-in-${valueBubbleSound}.mp3`;
        sound.volume = 0.2;
        sound.play().catch((e) => console.error(e));
    }

    $: volumePercent = Math.round(volumeProximityDiscussion * 100);
</script>

<div class="u-set-page" data-testid="settings-{section}">
    {#if home && section === "privacy"}
        {#if $friendsEnabledStore}
            <FriendsSettings {home} onToggle={() => {}} onClose={() => {}} />
        {/if}
        <SettingSection title={$LL.home.settings.inRoom()}>
            <SettingSwitch
                id="ignoreFollowRequests-toggle"
                label={$LL.home.settings.followMe()}
                bind:checked={ignoreFollowRequests}
                onChange={changeIgnoreFollowRequests}
            />
            {#if $friendsEnabledStore}
                <SettingLink
                    label={$LL.home.settings.blockedPeople()}
                    value={blockedCount > 0 ? String(blockedCount) : $LL.home.settings.nobodyBlocked()}
                    testId="settings-blocked"
                    onClick={() => homeSheetStore.open({ kind: "blocked" })}
                />
            {/if}
        </SettingSection>
    {:else if home && section === "sound"}
        <SettingSection title={$LL.home.settings.voices()}>
            <div class="u-set-row u-set-slider-row">
                <label class="u-set-label" for="voices-nearby">{$LL.menu.settings.voicesNearby()}</label>
                <div class="u-set-slider">
                    <IconMute font-size="18" aria-hidden="true" />
                    <input
                        id="voices-nearby"
                        type="range"
                        min="0"
                        max="1"
                        step="0.1"
                        style="--u-fill: {volumePercent}%"
                        aria-valuetext="{volumePercent}%"
                        bind:value={volumeProximityDiscussion}
                        on:change={updateVolumeProximityDiscussion}
                    />
                    <IconUnMute font-size="18" aria-hidden="true" />
                </div>
            </div>
            <SettingSwitch
                id="decreaseAudioPlayerVolumeWhileTalking-toggle"
                label={$LL.menu.settings.lowerMusicWhileTalking()}
                bind:checked={decreaseAudioPlayerVolumeWhileTalking}
                onChange={changeDecreaseAudioPlayerVolumeWhileTalking}
            />
            <SettingChoice
                id="bubble-sound"
                label={$LL.menu.settings.joinSound()}
                value={valueBubbleSound}
                options={bubbleSoundOptions}
                open={openChoice === "bubble-sound"}
                onToggle={() => toggleChoice("bubble-sound")}
                onSelect={selectBubbleSound}
            >
                <button
                    slot="extra"
                    type="button"
                    class="u-set-play"
                    aria-label={$LL.menu.settings.playJoinSound()}
                    title={$LL.menu.settings.playJoinSound()}
                    on:click={playBubbleSound}
                >
                    <IconPlayFilled font-size="14" />
                </button>
            </SettingChoice>
            <SettingSwitch
                id="changeBlockAudio"
                label={$LL.menu.settings.muteMapSounds()}
                bind:checked={blockAudio}
                onChange={changeBlockAudio}
            />
        </SettingSection>
        <SettingSection title={$LL.home.settings.quality()}>
            <SettingChoice
                id="video-quality"
                label={$LL.home.settings.camera()}
                value={videoQuality}
                options={qualityOptions}
                open={openChoice === "video-quality"}
                onToggle={() => toggleChoice("video-quality")}
                onSelect={selectVideoQuality}
            />
            <SettingChoice
                id="screen-share-quality"
                label={$LL.home.settings.sharedScreen()}
                value={screenShareQuality}
                options={qualityOptions}
                open={openChoice === "screen-share-quality"}
                onToggle={() => toggleChoice("screen-share-quality")}
                onSelect={selectScreenShareQuality}
            />
        </SettingSection>
        <SettingSection title={$LL.home.settings.away()}>
            <SettingSwitch
                id="cam-toggle"
                label={$LL.menu.settings.keepCameraOn()}
                hint={valueCameraPrivacySettings
                    ? $LL.menu.settings.keptOnWhenAway()
                    : $LL.menu.settings.turnedOffWhenAway()}
                bind:checked={valueCameraPrivacySettings}
                onChange={changeCameraPrivacySettings}
            />
            <SettingSwitch
                id="mic-toggle"
                label={$LL.menu.settings.keepMicOn()}
                hint={valueMicrophonePrivacySettings
                    ? $LL.menu.settings.keptOnWhenAway()
                    : $LL.menu.settings.turnedOffWhenAway()}
                bind:checked={valueMicrophonePrivacySettings}
                onChange={changeMicrophonePrivacySettings}
            />
        </SettingSection>
        <SettingSection>
            <SettingLink
                label={$LL.home.settings.devices()}
                icon={IconVideo}
                testId="settings-devices"
                onClick={editCameraAndMicrophone}
            />
        </SettingSection>
    {:else if home && section === "general"}
        <SettingSection title={$LL.home.settings.lookAndMap()}>
            <SettingSwitch
                id="changeDisableAnimations"
                label={$LL.home.settings.calmMap()}
                hint={$LL.home.settings.calmMapHint()}
                bind:checked={disableAnimations}
                onChange={changeDisableAnimations}
            />
            <SettingSwitch
                id="picture-in-picture-toggle"
                label={$LL.home.settings.smallPicture()}
                hint={$LL.home.settings.smallPictureHint()}
                bind:checked={allowPictureInPicture}
                onChange={changePictureInPicture}
            />
            <SettingSwitch
                id="cowebsiteTrigger-toggle"
                label={$LL.home.settings.askWebsites()}
                hint={$LL.home.settings.askWebsitesHint()}
                bind:checked={forceCowebsiteTrigger}
                onChange={changeForceCowebsiteTrigger}
            />
            {#if canFullscreen}
                <SettingSwitch
                    id="fullscreen-toggle"
                    label={$LL.menu.settings.fullscreen()}
                    bind:checked={fullscreen}
                    onChange={changeFullscreen}
                />
            {/if}
        </SettingSection>
        <SettingSection>
            <SettingLink
                label={$LL.home.you.language()}
                value={languageName($locale)}
                icon={IconLanguage}
                testId="language"
                onClick={pickLanguage}
            />
            {#each pages as page (page.key)}
                <SettingLink
                    label={page.label}
                    icon={page.key === SubMenusInterface.report ? IconBug : IconMapSearch}
                    testId="settings-page-{page.key}"
                    onClick={() => onOpenPage(page.key)}
                />
            {/each}
        </SettingSection>
    {:else if section === "notifications"}
        <NotificationsSettings {home} {openChoice} onToggleChoice={toggleChoice} />
    {:else if section === "sound"}
        <div class="u-set-col">
            <SettingSection title={$LL.menu.settings.sections.video()}>
                <SettingChoice
                    id="video-quality"
                    label={$LL.menu.settings.cameraQuality()}
                    value={videoQuality}
                    options={qualityOptions}
                    open={openChoice === "video-quality"}
                    onToggle={() => toggleChoice("video-quality")}
                    onSelect={selectVideoQuality}
                />
                <SettingChoice
                    id="screen-share-quality"
                    label={$LL.menu.settings.screenShareQuality()}
                    value={screenShareQuality}
                    options={qualityOptions}
                    open={openChoice === "screen-share-quality"}
                    onToggle={() => toggleChoice("screen-share-quality")}
                    onSelect={selectScreenShareQuality}
                />
            </SettingSection>
        </div>
        <div class="u-set-col">
            <SettingSection title={$LL.menu.settings.sections.sound()}>
                <div class="u-set-row u-set-slider-row">
                    <label class="u-set-label" for="voices-nearby">{$LL.menu.settings.voicesNearby()}</label>
                    <div class="u-set-slider">
                        <IconMute font-size="18" aria-hidden="true" />
                        <input
                            id="voices-nearby"
                            type="range"
                            min="0"
                            max="1"
                            step="0.1"
                            style="--u-fill: {volumePercent}%"
                            aria-valuetext="{volumePercent}%"
                            bind:value={volumeProximityDiscussion}
                            on:change={updateVolumeProximityDiscussion}
                        />
                        <IconUnMute font-size="18" aria-hidden="true" />
                    </div>
                </div>
                <SettingChoice
                    id="bubble-sound"
                    label={$LL.menu.settings.joinSound()}
                    wideLabel={$LL.menu.settings.joinSoundShort()}
                    value={valueBubbleSound}
                    options={bubbleSoundOptions}
                    open={openChoice === "bubble-sound"}
                    onToggle={() => toggleChoice("bubble-sound")}
                    onSelect={selectBubbleSound}
                >
                    <button
                        slot="extra"
                        type="button"
                        class="u-set-play"
                        aria-label={$LL.menu.settings.playJoinSound()}
                        title={$LL.menu.settings.playJoinSound()}
                        on:click={playBubbleSound}
                    >
                        <IconPlayFilled font-size="14" />
                    </button>
                </SettingChoice>
                <SettingSwitch
                    id="decreaseAudioPlayerVolumeWhileTalking-toggle"
                    label={$LL.menu.settings.lowerMusicWhileTalking()}
                    bind:checked={decreaseAudioPlayerVolumeWhileTalking}
                    onChange={changeDecreaseAudioPlayerVolumeWhileTalking}
                />
                <SettingSwitch
                    id="changeBlockAudio"
                    label={$LL.menu.settings.muteMapSounds()}
                    bind:checked={blockAudio}
                    onChange={changeBlockAudio}
                />
            </SettingSection>
        </div>
    {:else}
        <div class="u-set-col">
            <SettingSection>
                <SettingChoice
                    id="language"
                    label={$LL.menu.settings.language.title()}
                    value={$locale}
                    options={localeOptions}
                    open={openChoice === "language"}
                    onToggle={() => toggleChoice("language")}
                    onSelect={selectLocale}
                />
            </SettingSection>
            {#if $friendsEnabledStore}
                <FriendsSettings
                    open={openChoice === "friend-requests-from"}
                    onToggle={() => toggleChoice("friend-requests-from")}
                    onClose={() => (openChoice = undefined)}
                />
            {/if}
            <SettingSection title={$LL.menu.settings.sections.away()}>
                <SettingSwitch
                    id="cam-toggle"
                    label={$LL.menu.settings.keepCameraOn()}
                    hint={valueCameraPrivacySettings
                        ? $LL.menu.settings.keptOnWhenAway()
                        : $LL.menu.settings.turnedOffWhenAway()}
                    bind:checked={valueCameraPrivacySettings}
                    onChange={changeCameraPrivacySettings}
                />
                <SettingSwitch
                    id="mic-toggle"
                    label={$LL.menu.settings.keepMicOn()}
                    hint={valueMicrophonePrivacySettings
                        ? $LL.menu.settings.keptOnWhenAway()
                        : $LL.menu.settings.turnedOffWhenAway()}
                    bind:checked={valueMicrophonePrivacySettings}
                    onChange={changeMicrophonePrivacySettings}
                />
            </SettingSection>
        </div>
        <div class="u-set-col">
            <SettingSection title={$LL.menu.settings.sections.screen()}>
                <SettingSwitch
                    id="cowebsiteTrigger-toggle"
                    label={$LL.menu.settings.askBeforeWebsites()}
                    bind:checked={forceCowebsiteTrigger}
                    onChange={changeForceCowebsiteTrigger}
                />
                <SettingSwitch
                    id="changeDisableAnimations"
                    label={$LL.menu.settings.calmMap()}
                    bind:checked={disableAnimations}
                    onChange={changeDisableAnimations}
                />
                <SettingSwitch
                    id="picture-in-picture-toggle"
                    label={$LL.menu.settings.pictureInPicture()}
                    bind:checked={allowPictureInPicture}
                    onChange={changePictureInPicture}
                />
                {#if canFullscreen}
                    <SettingSwitch
                        id="fullscreen-toggle"
                        label={$LL.menu.settings.fullscreen()}
                        bind:checked={fullscreen}
                        onChange={changeFullscreen}
                    />
                {/if}
            </SettingSection>
            <SettingSection title={pages.length > 1 ? $LL.menu.settings.sections.help() : undefined}>
                {#each pages as page (page.key)}
                    <SettingLink
                        label={page.label}
                        testId="settings-page-{page.key}"
                        onClick={() => onOpenPage(page.key)}
                    />
                {/each}
            </SettingSection>
        </div>
    {/if}
</div>
