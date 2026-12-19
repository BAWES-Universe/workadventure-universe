<script lang="ts">
    import { getContext, hasContext, onDestroy } from "svelte";
    import { REPLY_CARDS_CONTEXT, type ReplyCardsActions } from "./replyCardsContext";
    import { letterOf, tileColour } from "./letterTile";
    import { isOwnServerMedia } from "./mediaReference";

    /** A media reference on this chat's own server (a thumbnail the Brick's server stored), or nothing: the tile shows. */
    export let reference: string | undefined = undefined;
    /** The name the tile's letter comes from: the shop, else the item. */
    export let name: string | undefined = undefined;

    const actions = hasContext(REPLY_CARDS_CONTEXT) ? getContext<ReplyCardsActions>(REPLY_CARDS_CONTEXT) : undefined;

    let url: string | undefined;
    let failed = false;
    let hold: { release: () => void } | undefined;
    /** Which reference is being drawn: an answer for an older one (the picture changed or was taken away meanwhile) is dropped. */
    let drawn: string | undefined;

    function release() {
        hold?.release();
        hold = undefined;
    }

    // One box of one size from the first draw, so a picture that arrives late never moves the chat: placeholder, then picture, or the tile.
    // The reference can change while the card stays (the pictures event came after the words, or was removed): the old hold is let go first.
    function load(next: string | undefined) {
        drawn = next;
        release();
        url = undefined;
        failed = false;
        if (actions && isOwnServerMedia(next, actions.accountId())) {
            const held = actions.holdPicture(next as string);
            hold = held;
            held.url
                .then((resolved) => {
                    if (drawn !== next) return;
                    if (resolved) url = resolved;
                    else failed = true;
                })
                .catch(() => {
                    if (drawn === next) failed = true;
                });
        } else {
            failed = true;
        }
    }

    $: load(reference);

    onDestroy(release);
</script>

<span class="picture-box" aria-hidden="true">
    {#if url && !failed}
        <img src={url} alt="" draggable="false" on:error={() => (failed = true)} />
    {:else if failed}
        <span class="tile" style:background={tileColour(name)}>{letterOf(name)}</span>
    {/if}
</span>

<style>
    .picture-box {
        display: block;
        flex: none;
        width: 64px;
        height: 64px;
        border-radius: 8px;
        overflow: hidden;
        background: rgba(255, 255, 255, 0.08);
    }
    img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: cover;
        background: #fff;
    }
    .tile {
        display: flex;
        width: 100%;
        height: 100%;
        align-items: center;
        justify-content: center;
        font-size: 24px;
        font-weight: 700;
        color: #fff;
    }
</style>
