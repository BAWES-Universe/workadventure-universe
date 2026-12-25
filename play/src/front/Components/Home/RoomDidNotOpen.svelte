<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { membersOnlyExit } from "../../Connection/MembersOnlyExit";
    import type { ComingRoom, RoomFailure } from "../../Home/ChatBeforeRoom";
    import { mapCoveredBelowStore } from "../../Home/HomeNavSize";
    import { chatOrPanelOpenStore, homeTabStore } from "../../Home/HomePanelStore";
    import { goToRoom, tryRoomAgain } from "../../Home/HomeRooms";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { keptRoomPicture } from "../../Home/Pictures/RoomPictures";
    import { IconDoorExit, IconLock, IconRefresh, IconUsers } from "@wa-icons";

    /**
     * In the place of a room that can't be shown: why, and what to do about it. The chats, the places and everything else
     * go on around it.
     */
    export let room: ComingRoom["room"];
    export let failure: RoomFailure;

    const icons = { failed: IconRefresh, members: IconLock, gone: IconDoorExit, full: IconUsers, old: IconRefresh };

    let picture: string | undefined;
    onMount(() => {
        keptRoomPicture(room.href)
            .then((kept) => (picture = kept?.url))
            .catch((error: unknown) => console.error(error));
    });

    $: words = $LL.home.place;
    $: name = room.roomName?.trim();
    $: subject = name || words.thisRoom();
    $: said = {
        failed: { title: words.roomDidNotOpen({ room: subject }), hint: words.chatsWork() },
        members: {
            title: name ? words.roomForMembers({ room: name }) : words.thisRoomForMembers(),
            hint: words.forMembersHint(),
        },
        gone: { title: words.roomGone({ room: subject }), hint: words.roomGoneHint() },
        full: { title: words.roomFull({ room: subject }), hint: words.roomFullHint() },
        old: { title: $LL.home.newVersion.title(), hint: $LL.home.newVersion.hint() },
    }[failure];
    $: again = failure === "failed" || failure === "full";
    // The room they were in just before this one turned them away.
    $: exit = failure === "members" ? membersOnlyExit(room.key, window.location.href) : undefined;
    // On a phone a page covers it, unless the map is what is open.
    $: covered = $chatSheetLayoutStore && $homeTabStore !== "map";
</script>

<section class="did-not-open uh" data-testid="roomDidNotOpen" data-reason={failure} inert={covered ? true : undefined}>
    {#if picture}
        <img src={picture} alt="" draggable="false" />
    {/if}
    <div
        class="did-not-open-free"
        class:beside={$chatOrPanelOpenStore}
        class:covered
        style="bottom: {$mapCoveredBelowStore}px"
    >
        <div class="uh-none" role="alert">
            <span class="did-not-open-icon"
                ><svelte:component this={icons[failure]} font-size="28" aria-hidden="true" /></span
            >
            <h2 class="uh-h">{said.title}</h2>
            <p>{said.hint}</p>
            {#if failure === "old"}
                <button
                    type="button"
                    class="uh-cta"
                    data-testid="roomNewVersion"
                    on:click={() => window.location.reload()}
                >
                    {$LL.home.newVersion.load()}
                </button>
            {:else if again}
                <button type="button" class="uh-cta" data-testid="roomTryAgain" on:click={tryRoomAgain}>
                    {words.tryAgain()}
                </button>
            {:else if exit?.kind === "back"}
                {@const back = exit}
                <button
                    type="button"
                    class="uh-cta"
                    data-testid="roomGoBack"
                    on:click={() => goToRoom(back.href, false, back.name)}
                >
                    {words.backToRoom({ room: back.name?.trim() || words.thisRoom() })}
                </button>
            {/if}
            {#if failure !== "old"}
                <button
                    type="button"
                    class={again || exit?.kind === "back" ? "uh-sec" : "uh-cta"}
                    data-testid="roomSeeOthers"
                    on:click={() => openHomeTab("space")}
                >
                    {words.otherRooms()}
                </button>
            {/if}
        </div>
    </div>
</section>

<style>
    .did-not-open {
        position: absolute;
        inset: 0;
        z-index: 1;
        overflow: hidden;
        background: rgb(var(--u-ink, 20 18 30));
    }
    .did-not-open img {
        position: absolute;
        inset: -12px;
        width: calc(100% + 24px);
        height: calc(100% + 24px);
        object-fit: cover;
        image-rendering: pixelated;
        filter: grayscale(1) brightness(0.28) blur(3px);
    }
    .did-not-open-free {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
    }
    .did-not-open-free.covered {
        display: none;
    }
    @media (min-width: 1024px) {
        .did-not-open-free {
            inset-inline-start: 98px;
        }
        .did-not-open-free.beside {
            inset-inline-start: 516px;
        }
    }
    .did-not-open .uh-none {
        position: relative;
        max-width: 420px;
    }
    .did-not-open .uh-h {
        font-size: 22px;
        text-wrap: balance;
    }
    .did-not-open-icon {
        display: grid;
        place-items: center;
        width: 64px;
        height: 64px;
        margin-bottom: 4px;
        border-radius: 32px;
        background: #1f1c2f;
        box-shadow: 0 0 0 1px var(--uh-edge);
    }
</style>
