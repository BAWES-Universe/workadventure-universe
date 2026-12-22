<script lang="ts">
    import { onMount } from "svelte";
    import { fade } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { keptRoomPicture, showRoomPicture } from "../../Home/Pictures/RoomPictures";
    import { mapCoveredBelowStore } from "../../Home/HomeNavSize";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { loadingProgressStore } from "../../Stores/LoaderStore";

    /**
     * Where the room will be, while it loads behind the chats: the picture kept of it, if this device has one, and how
     * far it is.
     */

    const room = gameManager.currentStartedRoom;
    let picture: string | undefined;

    onMount(() => {
        keptRoomPicture(room.href)
            .then((url) => (picture = url))
            .catch((error: unknown) => console.error(error));
        // Next time there is a picture of the room as it is now. It waits for the room to be up and settled.
        return () => {
            setTimeout(() => {
                showRoomPicture(room.href, () => undefined).catch((error: unknown) => console.error(error));
            }, 5000);
        };
    });

    const name = room.roomName?.trim();
</script>

<div class="on-its-way" data-testid="roomOnItsWay" out:fade={{ duration: 300 }}>
    {#if picture}
        <img src={picture} alt="" draggable="false" />
    {/if}
    <div class="on-its-way-free" style="bottom: {$mapCoveredBelowStore}px">
        <div class="on-its-way-card u-surface-flat" role="status">
            <span>{name ? $LL.home.place.opening({ room: name }) : $LL.home.place.openingRoom()}</span>
            <div class="on-its-way-bar">
                <div style="width: {Math.round($loadingProgressStore * 100)}%" />
            </div>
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
    .on-its-way img {
        position: absolute;
        inset: -24px;
        width: calc(100% + 48px);
        height: calc(100% + 48px);
        object-fit: cover;
        filter: blur(12px) brightness(0.7);
    }
    .on-its-way-free {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
    }
    @media (min-width: 1024px) {
        /* The middle of what the rail and the panel beside it leave free. */
        .on-its-way-free {
            inset-inline-start: 460px;
        }
    }
    .on-its-way-card {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 200px;
        max-width: min(320px, 80%);
        padding: 14px 18px;
        border-radius: 18px;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        text-align: center;
    }
    .on-its-way-card span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .on-its-way-bar {
        height: 4px;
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
</style>
