<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { mobileLayoutStore } from "../../Stores/MobileLayoutStore";
    import {
        inExternalServiceStore,
        myCameraStore,
        myMicrophoneStore,
        proximityMeetingStore,
    } from "../../Stores/MyMediaStore";
    import { deviceListOpenRequestStore } from "../../Stores/NewDeviceStore";
    import { screenSharingAvailableStore } from "../../Stores/ScreenSharingStore";
    import { isInRemoteConversation } from "../../Stores/StreamableCollectionStore";
    import { IconChevronUp } from "../Icons";
    import MediaSettingsList from "./MediaSettingsList.svelte";
    import CameraMenuItem from "./MenuIcons/CameraMenuItem.svelte";
    import MicrophoneMenuItem from "./MenuIcons/MicrophoneMenuItem.svelte";
    import PictureInPictureMenuItem from "./MenuIcons/PictureInPictureMenuItem.svelte";
    import ScreenSharingMenuItem from "./MenuIcons/ScreenSharingMenuItem.svelte";

    /** The microphone and the camera, with the arrow that opens the list of devices between them. */

    /** Without the arrow, where there is no room for the list. */
    export let withDevices = true;
    /** Screen sharing beside them. Phones have it with Follow and Lock. */
    export let withScreen = true;

    let devicesOpen = false;

    // "Choose device" on the new device card opens the list.
    $: if (withDevices && $deviceListOpenRequestStore) {
        devicesOpen = true;
        deviceListOpenRequestStore.set(false);
    }
</script>

<div class="hardware group/hardware flex items-center relative">
    {#if !$inExternalServiceStore && $proximityMeetingStore && $myMicrophoneStore}
        <MicrophoneMenuItem />
    {/if}

    {#if withDevices}
        <!-- The device arrow sits on the seam between the microphone and the camera: this anchor takes no width, so the
             tab is centred on the seam at every bar size. A span, not a div, so the segments' first/last-of-type rounding
             ignores it. -->
        <span class="device-arrow-anchor relative self-stretch w-0 z-10">
            <button
                type="button"
                class="device-arrow"
                class:open={devicesOpen}
                aria-label={$LL.actionbar.editCamMic()}
                aria-expanded={devicesOpen}
                on:click|stopPropagation|preventDefault={() => (devicesOpen = !devicesOpen)}
            >
                <span class="device-arrow-tab u-surface-flat">
                    <IconChevronUp
                        stroke={2}
                        class="device-arrow-chevron aspect-square transition-transform {devicesOpen
                            ? ''
                            : 'rotate-180'}"
                    />
                </span>
            </button>
        </span>
        {#if devicesOpen}
            <MediaSettingsList on:close={() => (devicesOpen = false)} />
        {/if}
    {/if}

    {#if !$inExternalServiceStore && $myCameraStore}
        <CameraMenuItem />
    {/if}

    {#if withScreen && $screenSharingAvailableStore && !$mobileLayoutStore}
        <ScreenSharingMenuItem />
        {#if $isInRemoteConversation}
            <PictureInPictureMenuItem />
        {/if}
    {/if}
</div>

<style lang="scss">
    /* The device arrow: a small ink pill like the bar's own, centred on the microphone | camera seam. It hangs below
       the bar on desktop (shown on hover, focus, or while the list is open) and sits above it on phones (always
       shown). The brand gradient means "open", as it means "on" everywhere else in the bar. */
    .device-arrow {
        position: absolute;
        left: 0;
        top: calc(100% + 2px);
        transform: translateX(-50%);
        display: flex;
        align-items: flex-start;
        justify-content: center;
        /* The whole box takes the tap: 40x22 around a 32x18 tab. */
        width: 40px;
        height: 22px;
        padding-top: 2px;
        background: transparent;
        border: 0;
        cursor: pointer;
        opacity: 0;
        transition: opacity 150ms ease;
        -webkit-tap-highlight-color: transparent;
    }
    /* Shown while the pointer is over the microphone or camera, while either has the keyboard focus, and while the
       list is open. Written here, not as Tailwind group-hover classes: this component's own opacity: 0 outranks
       those, which left the arrow invisible until clicked. */
    .hardware:hover .device-arrow,
    .hardware:focus-within .device-arrow,
    .device-arrow.open,
    .device-arrow:focus-visible {
        opacity: 1;
    }
    @media (hover: none) {
        .device-arrow {
            opacity: 1;
        }
    }
    .device-arrow:focus-visible {
        outline: none;
    }
    .device-arrow-tab {
        display: grid;
        place-items: center;
        width: 32px;
        height: 18px;
        border-radius: 9999px;
        color: #fff;
        transition: background 150ms ease;
    }
    .device-arrow:focus-visible .device-arrow-tab {
        box-shadow: 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .device-arrow:hover .device-arrow-tab {
            background: linear-gradient(180deg, rgb(48 44 70 / 0.95), rgb(var(--u-ink) / 0.95));
        }
    }
    .device-arrow.open .device-arrow-tab {
        background: linear-gradient(135deg, #8629fc, #4156f6);
        box-shadow: 0 6px 18px -6px rgba(134, 41, 252, 0.9);
    }
    .device-arrow :global(.device-arrow-chevron) {
        width: 14px;
        height: 14px;
    }
    /* Touch screens with the bar at the top (tablets): the tab looks the same, but a finger gets a 44x44 tap zone. */
    @media (pointer: coarse) {
        .device-arrow {
            width: 44px;
            height: 44px;
        }
    }
    /* Phones (Tailwind's mobile: variant, written as a list the compiler can read): the bar is at the bottom, so the
       tab sits above it, a little bigger, with a 44px tall tap zone. The chevron flips: closed points up (the list
       opens upwards), open points down. */
    @media (max-height: 960px) and (max-width: 480px) and (pointer: coarse),
        (max-height: 480px) and (max-width: 960px) and (pointer: coarse) {
        .device-arrow {
            top: auto;
            bottom: 100%;
            align-items: flex-end;
            width: 44px;
            height: 44px;
            padding-top: 0;
            padding-bottom: 6px;
            opacity: 1;
        }
        .device-arrow-tab {
            width: 36px;
            height: 22px;
            transform: rotate(180deg);
        }
    }
    /* In the round pill of the home (PhoneHardware.svelte) it is at the pill's end on a touch screen: a tab of its own
       over the pill hid the map. */
    @media (hover: none) {
        :global(.uh-hw) .device-arrow-anchor {
            order: 3;
            width: 32px;
        }
        :global(.uh-hw) .device-arrow {
            top: 0;
            bottom: auto;
            left: 0;
            align-items: center;
            width: 32px;
            height: 100%;
            padding: 0;
            transform: none;
        }
        :global(.uh-hw) .device-arrow-tab {
            width: 28px;
            height: 28px;
            color: var(--uh-mut);
        }
        :global(.uh-hw) .device-arrow:not(.open) .device-arrow-tab {
            background: none;
            box-shadow: none;
            backdrop-filter: none;
        }
    }
</style>
