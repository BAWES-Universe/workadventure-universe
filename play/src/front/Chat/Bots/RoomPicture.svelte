<script lang="ts">
    /** The wide picture on top of a room card: the copy on this chat's own server, else a plain tile with the room's letter. */
    import { getContext, hasContext, onDestroy } from "svelte";
    import { REPLY_CARDS_CONTEXT, type ReplyCardsActions } from "./ReplyCards/replyCardsContext";
    import { letterOf, tileColour } from "./ReplyCards/letterTile";
    import { isOwnServerMedia } from "./ReplyCards/mediaReference";

    export let reference: string | undefined = undefined;
    export let name: string;

    const actions = hasContext(REPLY_CARDS_CONTEXT) ? getContext<ReplyCardsActions>(REPLY_CARDS_CONTEXT) : undefined;

    let url: string | undefined;
    let hold: { release: () => void } | undefined;
    let drawn: string | undefined;

    function load(next: string | undefined) {
        drawn = next;
        hold?.release();
        hold = undefined;
        url = undefined;
        if (!actions || !isOwnServerMedia(next, actions.accountId())) return;
        const held = actions.holdPicture(next as string);
        hold = held;
        held.url
            .then((resolved) => {
                if (drawn === next) url = resolved;
            })
            .catch((error) => console.warn("A room's picture could not be loaded", error));
    }

    $: load(reference);

    onDestroy(() => hold?.release());
</script>

<!-- One box of one size from the first draw, so a picture that arrives late never moves the chat -->
<div class="room-picture" aria-hidden="true" data-testid="botRoomCardPicture">
    {#if url}
        <img src={url} alt="" draggable="false" on:error={() => (url = undefined)} />
    {:else}
        <span class="tile" style:background={tileColour(name)}>{letterOf(name)}</span>
    {/if}
</div>

<style>
    .room-picture {
        height: 110px;
        margin-bottom: 8px;
        border-radius: 8px;
        overflow: hidden;
        background: rgba(255, 255, 255, 0.08);
    }
    img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: cover;
    }
    .tile {
        display: flex;
        width: 100%;
        height: 100%;
        align-items: center;
        justify-content: center;
        font-size: 32px;
        font-weight: 700;
        color: #fff;
    }
</style>
