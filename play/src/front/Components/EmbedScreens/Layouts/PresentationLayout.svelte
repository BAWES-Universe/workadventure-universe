<script lang="ts">
    import { afterUpdate, onMount } from "svelte";
    import { writable } from "svelte/store";
    import { highlightedEmbedScreen } from "../../../Stores/HighlightedEmbedScreenStore";
    import CamerasContainer from "../CamerasContainer.svelte";
    import BroadcastLivePill from "../../Broadcast/BroadcastLivePill.svelte";
    import { liveBroadcastStore } from "../../../Stores/MegaphoneStore";
    import MediaBox from "../../Video/MediaBox.svelte";
    import ListenerBox from "../../Video/ListenerBox.svelte";
    import { inExternalServiceStore, proximityMeetingStore } from "../../../Stores/MyMediaStore";
    import { streamableCollectionStore } from "../../../Stores/StreamableCollectionStore";
    import { highlightFullScreen } from "../../../Stores/ActionsCamStore";
    import { isOnOneLine, playerMovedInTheLast10Seconds } from "../../../Stores/VideoLayoutStore";
    import PictureInPictureActionBar from "../../ActionBar/PictureInPictureActionBar.svelte";
    import { activePictureInPictureStore } from "../../../Stores/PeerStore";
    import { isListenerStore } from "../../../Stores/MediaStore";
    import { chatSheetHeightStore, chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { homeNavPlaceStore } from "../../../Home/HomeNavPlace";
    import { homeNavShownStore } from "../../../Home/HomePanelStore";
    import { phoneTabsStore } from "../../../Home/HomePhone";

    export let inPictureInPicture: boolean;
    /** How much of the start side a panel beside the tabs covers, in px: the videos stay clear of it. */
    export let panelWidth = 0;

    let camContainer: HTMLDivElement;
    let highlightScreen: HTMLDivElement;
    let containerHeight = 0;

    const windowSize = writable({
        height: window.innerHeight,
        width: window.innerWidth,
        camHeight: 0,
        screenShareHeight: 0,
    });

    const handleResize = () => {
        windowSize.set({
            height: window.innerHeight,
            width: window.innerWidth,
            camHeight: camContainer?.offsetHeight || 0,
            screenShareHeight: highlightScreen?.offsetHeight || 0,
        });
        resizeHeight();
    };

    afterUpdate(() => {
        modifySizeCamIfScreenShare();
    });

    onMount(() => {
        resizeHeight();
        window.addEventListener("resize", handleResize);

        return () => {
            window.removeEventListener("resize", handleResize);
        };
    });

    function resizeHeight() {
        let availableHeight = window.innerHeight - (camContainer?.offsetHeight || 0) - 72;
        if (availableHeight < 0) {
            availableHeight = 0;
        }
    }

    $: if ($highlightedEmbedScreen) modifySizeCamIfScreenShare();
    $: if ($highlightFullScreen) modifySizeCamIfScreenShare();

    function modifySizeCamIfScreenShare() {
        /*if (camContainer) {
            if ($highlightedEmbedScreen !== undefined && !$highlightFullScreen) {
                camContainer.style.transform = "scale(0.7)";
                camContainer.style.marginTop = "-24px";
                camContainer.style.marginBottom = "-8px";
            } else {
                camContainer.style.transform = "scale(1)";
                camContainer.style.marginTop = "0px";
                camContainer.style.marginBottom = "0px";
            }
        }*/
    }

    $: oneLineMaxHeight = containerHeight * 0.2;

    // On an upright phone with the tabs, the place and Leave are at the top of the map: the videos start under them.
    const UNDER_PLACE_PX = 56;
    // On its side they are at the end of the top: the videos stay before them.
    const BESIDE_PLACE_PX = 4;
    const PLACE_AND_LEAVE_PX = 330;

    // On a phone with the chat sheet open, the videos (and whoever is shown big) live in the space above the sheet,
    // laid out in rows whether the player walks or not: the sheet's handle sizes them.
    $: sheetOpen = !inPictureInPicture && $chatSheetLayoutStore && $chatSheetHeightStore > 0;
    $: oneLine = $isOnOneLine && !sheetOpen;
    $: layoutStyle =
        inPictureInPicture && $highlightedEmbedScreen != undefined
            ? "height: calc(100vh - 80px);"
            : sheetOpen
            ? `height: calc(100% + var(--u-home-bar-space, 0px) - ${$chatSheetHeightStore}px - 12px - env(safe-area-inset-top, 0px));`
            : $phoneTabsStore && !inPictureInPicture
            ? `padding-top: ${UNDER_PLACE_PX}px;`
            : $homeNavShownStore && $homeNavPlaceStore === "compact" && !inPictureInPicture
            ? `padding-top: ${BESIDE_PLACE_PX}px; padding-inline-end: ${PLACE_AND_LEAVE_PX}px;`
            : panelWidth > 0 && !inPictureInPicture
            ? `padding-inline-start: ${panelWidth}px;`
            : "";
</script>

{#if $proximityMeetingStore === true && !$inExternalServiceStore}
    <div
        class="presentation-layout flex pointer-events-none h-full mobile:h-[calc(100%-env(safe-area-inset-top))] w-full absolute mobile:mt-[calc(12px+env(safe-area-inset-top))]"
        class:flex-col={!inPictureInPicture || $highlightedEmbedScreen == undefined}
        class:flex-row-reverse={inPictureInPicture && $highlightedEmbedScreen != undefined}
        style={layoutStyle}
        bind:clientHeight={containerHeight}
    >
        {#if $liveBroadcastStore && !inPictureInPicture}
            <BroadcastLivePill inline />
        {/if}
        {#if $streamableCollectionStore.size > 0}
            <div
                class="justify-end md:justify-center w-full relative"
                class:max-height-quarter={oneLine && !inPictureInPicture}
                class:h-full={!oneLine || inPictureInPicture}
                class:overflow-y-auto={inPictureInPicture}
                class:flex-1={inPictureInPicture && $highlightedEmbedScreen != undefined}
                bind:this={camContainer}
            >
                <CamerasContainer
                    {oneLineMaxHeight}
                    isOnOneLine={oneLine}
                    oneLineMode={inPictureInPicture ? "vertical" : "horizontal"}
                />
            </div>
        {/if}

        <!-- Over the phone's chat sheet there is no room to show anyone big: they stay in the rows above it. -->
        {#if $streamableCollectionStore.size > 0 && $highlightedEmbedScreen && !$playerMovedInTheLast10Seconds && !sheetOpen}
            <div
                id="highlighted-media"
                class="md:mb-0"
                class:flex-1={!inPictureInPicture || $highlightedEmbedScreen == undefined}
                class:flex-[4]={inPictureInPicture && $highlightedEmbedScreen != undefined}
                class:mb-8={!inPictureInPicture || $highlightedEmbedScreen == undefined}
                class:mb-0={inPictureInPicture && $highlightedEmbedScreen != undefined}
                bind:this={highlightScreen}
            >
                {#key $highlightedEmbedScreen.uniqueId}
                    <MediaBox isHighlighted={true} videoBox={$highlightedEmbedScreen} />
                {/key}
            </div>
        {/if}

        {#if $activePictureInPictureStore}
            <div
                class="flex-none"
                class:fixed={inPictureInPicture && $highlightedEmbedScreen != undefined}
                class:bottom-0={inPictureInPicture && $highlightedEmbedScreen != undefined}
                class:left-0={inPictureInPicture && $highlightedEmbedScreen != undefined}
                class:right-0={inPictureInPicture && $highlightedEmbedScreen != undefined}
                class:w-full={inPictureInPicture && $highlightedEmbedScreen != undefined}
                class:transition-all={inPictureInPicture && $highlightedEmbedScreen != undefined}
                class:pointer-events-none={inPictureInPicture && $highlightedEmbedScreen != undefined}
                style="z-index: 20;"
            >
                <PictureInPictureActionBar />
            </div>
        {/if}

        {#if $streamableCollectionStore.size === 0 && $isListenerStore}
            <ListenerBox />
        {/if}
    </div>
{/if}

<style>
    .max-height-quarter {
        max-height: 25%;
    }
</style>
