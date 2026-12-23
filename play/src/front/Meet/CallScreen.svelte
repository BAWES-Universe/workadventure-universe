<script lang="ts">
    import { onDestroy } from "svelte";
    import type { MeetPerson } from "@workadventure/shared-utils/src/Meet/meet";
    import { MEET_REACTIONS } from "@workadventure/shared-utils/src/Meet/meet";
    import LL from "../../i18n/i18n-svelte";
    import type { MeetRoom, MeetTile } from "./MeetRoom";
    import { attachTrack } from "./attachTrack";
    import { avatarColour, avatarInitial, isolated } from "./avatar";
    import {
        IconCamera,
        IconMicrophoneOff,
        IconMicrophoneOn,
        IconMoodSmile,
        IconPhone,
        IconShare2,
        IconVideoOff,
        IconX,
    } from "@wa-icons";

    /**
     * The call itself, the same for the host and for a guest: the people in it, the microphone, camera, reactions and
     * the red button. The host also has the door ("wants to join"), the share button and "Remove".
     */
    export let meet: MeetRoom;
    export let subtitle: string;
    export let hangUpLabel: string;
    export let onHangUp: () => void;
    /** Host only. */
    export let onShare: (() => void) | undefined = undefined;
    export let waiting: MeetPerson[] = [];
    export let onAdmit: ((guestId: string) => void) | undefined = undefined;
    export let onDecline: ((guestId: string) => void) | undefined = undefined;
    export let onDeclineAll: (() => void) | undefined = undefined;
    export let onRemove: ((guestId: string) => void) | undefined = undefined;
    export let notice: string | undefined = undefined;

    const tiles = meet.tiles;
    const reactions = meet.reactions;
    const microphone = meet.microphone;
    const camera = meet.camera;
    const blocked = meet.blocked;
    const audioBlocked = meet.audioBlocked;
    const elsewhere = meet.elsewhere;

    let picking = false;
    let removing: { id: string; name: string } | undefined;

    /** A card that has just changed under a finger takes no tap: a double tap does not answer the next one unread. */
    const CARD_SETTLE_MS = 700;
    let settled = false;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    $: knock = waiting[0];
    $: knockShown = knock ? JSON.stringify([knock.id, knock.name]) : "";
    $: settle(knockShown);

    function settle(_card: string) {
        settled = false;
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => (settled = true), CARD_SETTLE_MS);
    }

    function answer(say: ((guestId: string) => void) | undefined) {
        if (settled && knock) say?.(knock.id);
    }

    onDestroy(() => {
        if (settleTimer) clearTimeout(settleTimer);
    });
    // Someone who left while their "Remove?" question was open has nothing left to remove
    $: if (removing && !$tiles.some((tile) => tile.info?.role === "guest" && tile.info.guestId === removing?.id)) {
        removing = undefined;
    }

    // A guest's name is what they typed, so it always says so. The host's is their account's.
    function shownName(tile: MeetTile): string {
        if (tile.isLocal) return $LL.meet.you();
        return tile.info?.role === "host" ? tile.name : $LL.meet.saysTheyAre({ name: isolated(tile.name) });
    }

    function askToRemove(tile: MeetTile) {
        if (tile.info?.role === "guest") removing = { id: tile.info.guestId, name: tile.name };
    }

    function remove() {
        if (removing) onRemove?.(removing.id);
        removing = undefined;
    }
</script>

<div class="meet-call" data-testid="meetCall">
    <header class="meet-head">
        <div class="meet-head-words">
            <h1>{$LL.meet.privateCall()}</h1>
            <p>{subtitle}</p>
        </div>
        {#if onShare}
            <button
                type="button"
                class="meet-icon"
                aria-label={$LL.meet.shareLink()}
                title={$LL.meet.shareLink()}
                data-testid="meetShare"
                on:click={onShare}
            >
                <IconShare2 font-size="20" />
            </button>
        {/if}
    </header>

    <div class="meet-tiles" class:meet-tiles-many={$tiles.length > 2} data-testid="meetTiles">
        {#each [...$tiles].sort((a, b) => Number(a.isLocal) - Number(b.isLocal)) as tile (tile.identity)}
            <div class="meet-tile" style="--meet-tint:{avatarColour(tile.name)}" data-testid="meetTile">
                {#if tile.videoTrack}
                    <!-- svelte-ignore a11y-media-has-caption -->
                    <video
                        use:attachTrack={tile.videoTrack}
                        class:meet-mirrored={tile.isLocal}
                        autoplay
                        playsinline
                        muted
                    />
                {:else}
                    <span class="meet-avatar" style="background:{avatarColour(tile.name)}" aria-hidden="true">
                        {avatarInitial(tile.name)}
                    </span>
                {/if}
                <span class="meet-name" data-testid="meetTileName">
                    {#if tile.micOn}<IconMicrophoneOn font-size="14" />{:else}<IconMicrophoneOff font-size="14" />{/if}
                    <span class="meet-name-words">{shownName(tile)}</span>
                </span>
                {#if onRemove && tile.info?.role === "guest"}
                    <button
                        type="button"
                        class="meet-icon meet-remove"
                        aria-label={$LL.meet.remove({ name: isolated(tile.name) })}
                        title={$LL.meet.remove({ name: isolated(tile.name) })}
                        data-testid="meetRemove"
                        on:click={() => askToRemove(tile)}
                    >
                        <IconX font-size="18" />
                    </button>
                {/if}
                <span class="meet-reactions" aria-live="polite">
                    {#each $reactions.filter((reaction) => reaction.identity === tile.identity) as reaction (reaction.key)}
                        <span class="meet-reaction">{reaction.emoji}</span>
                    {/each}
                </span>
            </div>
        {/each}
        {#if $tiles.length === 0}
            <p class="meet-connecting">{$LL.meet.connecting()}</p>
        {/if}
    </div>

    {#if $elsewhere}
        <p class="meet-notice" role="status">{$LL.meet.elsewhere()}</p>
    {/if}
    {#if notice}
        <p class="meet-notice" role="status">{notice}</p>
    {/if}
    {#if $blocked}
        <p class="meet-notice" role="status">
            {$blocked === "microphone" ? $LL.meet.yourMicBlocked() : $LL.meet.yourCamBlocked()}
        </p>
    {/if}
    {#if $audioBlocked}
        <button type="button" class="meet-hear" on:click={() => meet.startAudio()}>{$LL.meet.tapToHear()}</button>
    {/if}

    {#if knock && onAdmit && onDecline}
        {#key knock.id}
            <div class="meet-card" role="alertdialog" aria-labelledby="meetKnockTitle" data-testid="meetKnock">
                <div class="meet-card-person">
                    <span class="meet-avatar meet-avatar-small" style="background:{avatarColour(knock.name)}">
                        {avatarInitial(knock.name)}
                    </span>
                    <div class="meet-card-words">
                        <p class="meet-card-title" id="meetKnockTitle">
                            {$LL.meet.saysTheyAre({ name: isolated(knock.name) })}
                        </p>
                        <p class="meet-card-line">{$LL.meet.wantsToJoin()}</p>
                        {#if waiting.length > 1}
                            <p class="meet-card-line">{$LL.meet.moreWaiting({ count: waiting.length - 1 })}</p>
                        {/if}
                    </div>
                </div>
                {#if waiting.length > 1 && onDeclineAll}
                    <!-- Above the two answers, so that they stay where they are when it appears -->
                    <button
                        type="button"
                        class="meet-all"
                        data-testid="meetNotNowAll"
                        on:click={() => settled && onDeclineAll?.()}
                    >
                        {$LL.meet.notNowAll()}
                    </button>
                {/if}
                <div class="meet-card-buttons">
                    <button
                        type="button"
                        class="meet-button"
                        data-testid="meetNotNow"
                        on:click={() => answer(onDecline)}
                    >
                        {$LL.meet.notNow()}
                    </button>
                    <button
                        type="button"
                        class="meet-button meet-primary"
                        data-testid="meetLetIn"
                        on:click={() => answer(onAdmit)}
                    >
                        {$LL.meet.letIn()}
                    </button>
                </div>
            </div>
        {/key}
    {/if}

    {#if removing}
        <div class="meet-card" role="alertdialog" aria-labelledby="meetRemoveTitle" data-testid="meetRemoveCard">
            <p class="meet-card-title" id="meetRemoveTitle">
                {$LL.meet.removeQuestion({ name: isolated(removing.name) })}
            </p>
            <p class="meet-card-line">{$LL.meet.removeExplain()}</p>
            <div class="meet-card-buttons">
                <button type="button" class="meet-button" on:click={() => (removing = undefined)}>
                    {$LL.meet.cancel()}
                </button>
                <button type="button" class="meet-button meet-danger" data-testid="meetRemoveConfirm" on:click={remove}>
                    {$LL.meet.removeAction()}
                </button>
            </div>
        </div>
    {/if}

    {#if picking}
        <div class="meet-picker" role="menu">
            {#each MEET_REACTIONS as emoji (emoji)}
                <button
                    type="button"
                    role="menuitem"
                    class="meet-icon"
                    on:click={() => {
                        meet.react(emoji);
                        picking = false;
                    }}>{emoji}</button
                >
            {/each}
        </div>
    {/if}

    <footer class="meet-controls">
        <button
            type="button"
            class="meet-control"
            class:meet-off={!$microphone}
            aria-label={$LL.meet.microphone()}
            aria-pressed={$microphone}
            data-testid="meetMic"
            on:click={() => meet.setMicrophone(!$microphone)}
        >
            {#if $microphone}<IconMicrophoneOn font-size="22" />{:else}<IconMicrophoneOff font-size="22" />{/if}
        </button>
        <button
            type="button"
            class="meet-control"
            class:meet-off={!$camera}
            aria-label={$LL.meet.camera()}
            aria-pressed={$camera}
            data-testid="meetCamera"
            on:click={() => meet.setCamera(!$camera)}
        >
            {#if $camera}<IconCamera font-size="22" />{:else}<IconVideoOff font-size="22" />{/if}
        </button>
        <button
            type="button"
            class="meet-control"
            aria-label={$LL.meet.react()}
            aria-expanded={picking}
            data-testid="meetReact"
            on:click={() => (picking = !picking)}
        >
            <IconMoodSmile font-size="22" />
        </button>
        <button
            type="button"
            class="meet-control meet-hang-up"
            aria-label={hangUpLabel}
            title={hangUpLabel}
            data-testid="meetHangUp"
            on:click={onHangUp}
        >
            <IconPhone font-size="22" />
        </button>
    </footer>
</div>

<style>
    .meet-call {
        position: fixed;
        inset: 0;
        z-index: 1000;
        display: flex;
        flex-direction: column;
        gap: 10px;
        box-sizing: border-box;
        padding: max(14px, env(safe-area-inset-top)) 12px max(14px, env(safe-area-inset-bottom));
        background: #14121e;
        color: #fff;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        pointer-events: auto;
    }
    .meet-call > * {
        width: 100%;
        max-width: 960px;
        margin-inline: auto;
        box-sizing: border-box;
    }
    .meet-call button {
        margin: 0;
        font: inherit;
        cursor: pointer;
    }
    .meet-head {
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .meet-head-words {
        flex: 1;
        min-width: 0;
        text-align: start;
    }
    .meet-head h1 {
        margin: 0;
        letter-spacing: normal;
        text-transform: none;
        font-size: 16px;
        font-weight: 700;
        line-height: 22px;
    }
    .meet-head p {
        margin: 0;
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.65);
    }
    .meet-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 44px;
        height: 44px;
        flex: none;
        border: 0;
        border-radius: 999px;
        background: transparent;
        color: #fff;
    }
    .meet-tiles {
        display: flex;
        flex: 1;
        min-height: 0;
        flex-direction: column;
        gap: 10px;
    }
    .meet-tiles-many {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        grid-auto-rows: minmax(120px, 1fr);
        overflow-y: auto;
    }
    @media (min-width: 720px) {
        .meet-tiles:not(.meet-tiles-many) {
            flex-direction: row;
        }
    }
    .meet-tile {
        position: relative;
        display: flex;
        flex: 1;
        min-height: 0;
        min-width: 0;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        border-radius: 20px;
        background: linear-gradient(180deg, #232038, #1b1929);
        /* A wash of the person's own colour, where the browser can mix one */
        background: linear-gradient(180deg, color-mix(in srgb, var(--meet-tint) 28%, #1b1929), #1b1929);
    }
    .meet-tile video {
        width: 100%;
        height: 100%;
        object-fit: cover;
    }
    .meet-mirrored {
        transform: scaleX(-1);
    }
    .meet-avatar {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 80px;
        height: 80px;
        border-radius: 999px;
        font-size: 32px;
        font-weight: 700;
        color: #fff;
    }
    .meet-avatar-small {
        width: 40px;
        height: 40px;
        font-size: 17px;
    }
    .meet-name {
        position: absolute;
        bottom: 10px;
        inset-inline-start: 10px;
        display: inline-flex;
        max-width: calc(100% - 20px);
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        background: rgba(10, 8, 20, 0.7);
        font-size: 13px;
        font-weight: 600;
    }
    .meet-name-words {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .meet-tile .meet-remove {
        position: absolute;
        top: 6px;
        inset-inline-end: 6px;
        background: rgba(10, 8, 20, 0.7);
    }
    .meet-reactions {
        position: absolute;
        top: 10px;
        inset-inline-start: 10px;
        display: flex;
        gap: 4px;
        font-size: 30px;
    }
    .meet-connecting {
        margin: auto;
        color: rgba(255, 255, 255, 0.65);
    }
    .meet-notice {
        margin: 0;
        font-size: 13px;
        text-align: center;
        color: #ffd9a8;
    }
    .meet-hear {
        border: 0;
        border-radius: 999px;
        padding: 10px 16px;
        background: #fff;
        color: #14121e;
        font-weight: 700;
    }
    .meet-card {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        border: 1px solid rgba(167, 139, 250, 0.35);
        border-radius: 18px;
        background: #26223a;
        text-align: start;
    }
    .meet-card-person {
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .meet-card-words {
        min-width: 0;
    }
    .meet-card-title {
        margin: 0;
        overflow-wrap: anywhere;
        font-size: 15px;
        font-weight: 700;
    }
    .meet-card-line {
        margin: 0;
        font-size: 13px;
        color: rgba(255, 255, 255, 0.65);
    }
    .meet-card-buttons {
        display: flex;
        gap: 8px;
    }
    .meet-call .meet-all {
        align-self: flex-start;
        min-height: 44px;
        padding: 0 4px;
        border: 0;
        background: transparent;
        color: #c4b5fd;
        font-size: 13px;
        font-weight: 700;
    }
    .meet-button {
        flex: 1;
        min-height: 44px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.12);
        color: #fff;
        font-weight: 700;
    }
    .meet-call .meet-primary {
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .meet-call .meet-danger {
        background: #d92d4c;
    }
    .meet-picker {
        display: flex;
        justify-content: center;
        flex-wrap: wrap;
        font-size: 24px;
    }
    .meet-controls {
        display: flex;
        justify-content: center;
        gap: 18px;
    }
    .meet-control {
        display: inline-flex;
        width: 52px;
        height: 52px;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.14);
        color: #fff;
    }
    .meet-call .meet-off {
        background: rgba(255, 255, 255, 0.07);
        color: rgba(255, 255, 255, 0.7);
    }
    .meet-call .meet-hang-up {
        background: #d92d4c;
    }
    .meet-call button:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
    }
</style>
