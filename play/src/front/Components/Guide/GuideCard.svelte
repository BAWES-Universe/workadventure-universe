<script lang="ts">
    import { onMount } from "svelte";
    import { fly } from "svelte/transition";
    import { GuideTripReason } from "@workadventure/messages";
    import LL from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { closeGuide, endGuide, followStateStore, guideTripStore } from "../../Stores/FollowStore";
    import { cameraTilesClearStore } from "../../Stores/CameraTilesClearStore";
    import { chatVisibilityStore } from "../../Stores/ChatStore";
    import { chatFloatInsetStore, chatSidebarWidthStore } from "../../Chat/ChatSidebarWidthStore";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import BrickFace from "./BrickFace.svelte";
    import { guideCardPlace } from "./guideCardPlace";
    import { IconX } from "@wa-icons";

    /** Being taken somewhere (game #2406): who by, where to, and how it goes. A card at the top of the game. */
    let holder: HTMLDivElement | undefined;
    let below = 0;
    let beside = 0;

    // Asked "follow me?" meanwhile, that question comes first.
    $: trip = $followStateStore === "requesting" ? undefined : $guideTripStore;
    $: onTheWay = trip?.state === "coming" || trip?.state === "going" || trip?.state === "waiting";
    // On a desktop the chat floats over the start side of the game: how far in it reaches.
    $: chatEdge =
        $chatVisibilityStore && !$chatSheetLayoutStore && $chatFloatInsetStore > 0
            ? $chatSidebarWidthStore + $chatFloatInsetStore
            : 0;

    // With the chat sheet up on a phone, the camera tiles stand in the space above it: the card goes over them.
    $: overTiles = $chatVisibilityStore && $chatSheetLayoutStore;

    // Warnings go first and a person card keeps its place: this card moves out of their way.
    onMount(() => {
        const look = () => {
            if (holder) ({ below, beside } = guideCardPlace(holder));
        };
        look();
        const timer = setInterval(look, 250);
        return () => clearInterval(timer);
    });

    function keepGoing() {
        const current = $guideTripStore;
        if (!current) return;
        const gameScene = gameManager.getCurrentGameScene();
        const guide = gameScene.MapPlayersByKey.get(current.guide);
        const spot = guide ? { x: guide.x, y: guide.y } : { x: current.x, y: current.y };
        gameScene.moveTo(spot, true).catch((e) => console.warn(e));
    }

    function walkMeThere() {
        const current = $guideTripStore;
        if (!current) return;
        gameManager
            .getCurrentGameScene()
            .moveTo({ x: current.x, y: current.y }, true)
            .catch((e) => console.warn(e));
        closeGuide();
    }

    $: words = !trip
        ? undefined
        : trip.state === "coming"
        ? {
              title: $LL.chat.brick.guide.coming({ name: trip.name }),
              line: $LL.chat.brick.guide.comingLine({ place: trip.place }),
          }
        : trip.state === "going"
        ? {
              title: $LL.chat.brick.guide.taking({ name: trip.name, place: trip.place }),
              line: $LL.chat.brick.guide.walksAhead({ name: trip.name }),
          }
        : trip.state === "waiting"
        ? {
              title: $LL.chat.brick.guide.waiting({ name: trip.name }),
              line: $LL.chat.brick.guide.onTheWay({ place: trip.place }),
          }
        : trip.state === "arrived"
        ? {
              title: $LL.chat.brick.guide.arrived({ place: trip.place }),
              line: $LL.chat.brick.guide.staysHere({ name: trip.name }),
          }
        : trip.reason === GuideTripReason.GUIDE_BLOCKED
        ? { title: $LL.chat.brick.guide.cannotFind({ name: trip.name, place: trip.place }), line: "" }
        : trip.reason === GuideTripReason.GUIDE_TARGET_GONE
        ? { title: $LL.chat.brick.guide.placeGone({ place: trip.place }), line: "" }
        : {
              title: $LL.chat.brick.guide.wentBack({ name: trip.name }),
              line: $LL.chat.brick.guide.stillGet({ place: trip.place }),
          };
    $: walkable =
        trip?.state === "left" &&
        trip.reason !== GuideTripReason.GUIDE_BLOCKED &&
        trip.reason !== GuideTripReason.GUIDE_TARGET_GONE;
</script>

<div
    bind:this={holder}
    class="guide-holder"
    class:by-chat={chatEdge > 0}
    class:over-tiles={overTiles}
    style="--tiles-clear: {overTiles
        ? 0
        : $cameraTilesClearStore}px; --chat-edge: {chatEdge}px; --below: {below}px; --beside: {beside}px"
>
    {#if trip && words}
        <div
            class="guide-card u-surface pointer-events-auto flex items-center rounded-[22px] text-start text-white"
            role="status"
            data-testid="guide-bar"
            data-state={trip.state}
            in:fly={{ y: -80, duration: 300 }}
        >
            <BrickFace userId={trip.guide} name={trip.name} />
            <div class="guide-words min-w-0 flex-1 break-words">
                <p class="guide-title m-0">{words.title}</p>
                {#if words.line}
                    <p class="guide-line m-0">{words.line}</p>
                {/if}
            </div>
            {#if trip.state === "waiting"}
                <button type="button" class="u-cta guide-go" data-testid="guide-keep-going" on:click={keepGoing}
                    >{$LL.chat.brick.guide.keepGoing()}</button
                >
            {:else if walkable}
                <button type="button" class="u-cta guide-go" data-testid="guide-walk-me" on:click={walkMeThere}
                    >{$LL.chat.brick.guide.walkMeThere()}</button
                >
            {/if}
            <!-- While it is still coming the way to say no is the word. After that an X: on the way it ends the trip,
                 afterwards it only closes the card. -->
            {#if trip.state === "coming"}
                <button type="button" class="guide-stop" data-testid="guide-stop" on:click={endGuide}
                    >{$LL.follow.stop()}</button
                >
            {:else}
                <button
                    type="button"
                    class="guide-x"
                    aria-label={onTheWay ? $LL.follow.stop() : $LL.chat.brick.guide.close()}
                    data-testid={onTheWay ? "guide-stop" : "guide-close"}
                    on:click={onTheWay ? endGuide : closeGuide}><IconX font-size="20" /></button
                >
            {/if}
        </div>
    {/if}
</div>

<style>
    /* 14px under the top of the game (and the safe area, or the camera tiles), 12px from its sides. */
    .guide-holder {
        position: absolute;
        top: calc(max(var(--tiles-clear), env(safe-area-inset-top, 0px)) + 14px + var(--below));
        inset-inline: 12px;
        display: flex;
        justify-content: center;
        pointer-events: none;
    }
    /* The tiles are drawn at z-index 20. The person card takes the same layer and comes later, so it stays over. */
    .guide-holder.over-tiles {
        z-index: 21;
    }
    /* A person card at the right, on a computer. */
    .guide-holder {
        margin-right: var(--beside);
    }
    /* The chat floats over the start side: no further than needed to get past it. */
    .guide-holder.by-chat {
        inset-inline-start: clamp(12px, calc(2 * (var(--chat-edge) + 12px) + 440px - 100%), calc(100% - 320px));
    }
    .guide-card {
        width: 100%;
        max-width: 440px;
        gap: 11px;
        padding: 12px;
        padding-inline-end: 10px;
    }
    .guide-title {
        font-size: 15.5px;
        line-height: 1.25;
        font-weight: 700;
    }
    .guide-line {
        font-size: 13.5px;
        line-height: 1.38;
        color: rgba(255, 255, 255, 0.62);
    }
    .guide-go {
        flex: none;
        display: flex;
        align-items: center;
        height: 36px;
        margin: 0;
        padding: 0 14px;
        border-radius: 999px;
        font-size: 13.5px;
        font-weight: 700;
        white-space: nowrap;
    }
    .guide-stop {
        flex: none;
        min-height: 36px;
        margin: 0;
        margin-inline-end: 4px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.1);
        color: #fff;
        font-size: 13.5px;
        font-weight: 700;
        white-space: nowrap;
        cursor: pointer;
    }
    .guide-stop:hover {
        background: rgba(255, 255, 255, 0.16);
    }
    .guide-stop:focus-visible {
        outline: 2px solid #a78bfa;
    }
    .guide-x {
        flex: none;
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        margin: 0;
        margin-inline-start: -4px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: #fff;
        cursor: pointer;
    }
    .guide-x:hover {
        background: rgba(255, 255, 255, 0.08);
    }
    .guide-x:focus-visible {
        outline: 2px solid #a78bfa;
    }
    /* A narrow phone has no room for the words beside the button: it goes under them. */
    @media (max-width: 399px) {
        .guide-card {
            flex-wrap: wrap;
            row-gap: 8px;
        }
        .guide-words {
            flex-basis: 180px;
        }
        /* Stop is a short word: it stays beside them */
        [data-state="coming"] .guide-words {
            flex-basis: 140px;
        }
        .guide-go {
            order: 1;
            margin-inline-start: 55px;
        }
    }
</style>
