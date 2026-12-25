<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { fade } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { sameRoom } from "../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import type { ComingRoom } from "../../Home/ChatBeforeRoom";
    import { mapCoveredBelowStore } from "../../Home/HomeNavSize";
    import { chatOrPanelOpenStore, homeTabStore } from "../../Home/HomePanelStore";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { liveNowStore } from "../../Home/LivePlaces";
    import { lookingInStore } from "../../Home/LookIn";
    import { keptRoomPicture, showRoomPicture } from "../../Home/Pictures/RoomPictures";
    import { currentPlayerWokaStore } from "../../Stores/CurrentPlayerWokaStore";
    import { loadingProgressStore } from "../../Stores/LoaderStore";
    import Woka from "../Woka/Woka.svelte";

    /**
     * Where the room will be, while it loads behind the chats: the picture kept of it, if this device has one, and how
     * far it is.
     */
    export let room: ComingRoom["room"];

    /** Longer than this, the internet is slow. */
    const SLOW_AFTER_MS = 8_000;

    let picture: string | undefined;
    let slow = false;
    let online = navigator.onLine;
    const slowTimer = setTimeout(() => (slow = true), SLOW_AFTER_MS);
    onDestroy(() => clearTimeout(slowTimer));

    onMount(() => {
        keptRoomPicture(room.href)
            .then((kept) => (picture = kept?.url))
            .catch((error: unknown) => console.error(error));
        // Next time there is a picture of the room as it is now. It waits for the room to be up and settled.
        return () => {
            setTimeout(() => {
                showRoomPicture(room.href, () => undefined).catch((error: unknown) => console.error(error));
            }, 5000);
        };
    });

    $: words = $LL.home.place;
    $: name = room.roomName?.trim();
    $: opening = $lookingInStore
        ? name
            ? words.opening({ room: name })
            : words.openingRoom()
        : name
        ? words.walkingIn({ room: name })
        : words.walkingInRoom();
    $: inside = $liveNowStore.places.find((place) => sameRoom(place.url, room.href))?.count ?? 0;
    $: line = !online
        ? $LL.warning.offlineTitle()
        : slow
        ? words.slowInternet()
        : inside > 0
        ? words.inside(inside)
        : undefined;
    // On a phone the chats are a tab away, everywhere else they are beside it already.
    $: offersChats = (slow || !online) && $chatSheetLayoutStore && $homeTabStore === "map";
</script>

<svelte:window on:online={() => (online = true)} on:offline={() => (online = false)} />

<div class="on-its-way" class:asks={offersChats} data-testid="roomOnItsWay" out:fade={{ duration: 300 }}>
    {#if picture}
        <img src={picture} alt="" draggable="false" />
    {/if}
    <div class="on-its-way-free" class:beside={$chatOrPanelOpenStore} style="bottom: {$mapCoveredBelowStore}px">
        <div class="on-its-way-card uh uh-surf" role="status">
            <div class="on-its-way-who">
                {#if $currentPlayerWokaStore}<Woka src={$currentPlayerWokaStore} customWidth="54px" />{/if}
                <span class="uh-grow">
                    <span class="uh-t1">{opening}</span>
                    {#if line}<span class="uh-t2">{line}</span>{/if}
                </span>
            </div>
            <div class="on-its-way-bar">
                <div style="width: {Math.round($loadingProgressStore * 100)}%" />
            </div>
            {#if offersChats}
                <button
                    type="button"
                    class="uh-sec"
                    data-testid="readChatsMeanwhile"
                    on:click={() => openHomeTab("chats")}
                >
                    {words.readChats()}
                </button>
            {/if}
        </div>
    </div>
</div>

<style>
    /* Over the canvas, which is black until the room is drawn, and under every panel. */
    .on-its-way {
        position: absolute;
        inset: 0;
        z-index: 1;
        overflow: hidden;
        background: rgb(var(--u-ink, 20 18 30));
        pointer-events: none;
    }
    .on-its-way.asks {
        pointer-events: auto;
    }
    .on-its-way img {
        position: absolute;
        inset: -24px;
        width: calc(100% + 48px);
        height: calc(100% + 48px);
        object-fit: cover;
        image-rendering: pixelated;
        filter: blur(6px) brightness(0.6);
    }
    .on-its-way-free {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: flex-end;
        justify-content: center;
        padding: 16px;
    }
    @media (min-width: 1024px) {
        /* The middle of what the rail, and the panel beside it, leave free. */
        .on-its-way-free {
            inset-inline-start: 98px;
            align-items: center;
        }
        .on-its-way-free.beside {
            inset-inline-start: 516px;
        }
    }
    .on-its-way-card {
        display: flex;
        flex-direction: column;
        gap: 12px;
        width: min(400px, 100%);
        padding: 14px 16px;
        border-radius: 24px;
        color: #fff;
        text-align: start;
    }
    .on-its-way-who {
        display: flex;
        align-items: center;
        gap: 14px;
        min-height: 54px;
    }
    .on-its-way-bar {
        height: 6px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.14);
        overflow: hidden;
    }
    .on-its-way-bar div {
        height: 100%;
        border-radius: inherit;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        transition: width 0.4s ease-out;
    }
    .on-its-way-card .uh-sec {
        width: 100%;
    }
</style>
