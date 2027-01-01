<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import TopRowAvatar from "../Components/TopRow/TopRowAvatar.svelte";
    import { openBrickChatLink } from "./BrickChatLink";
    import { brickPicture, myBricksStore } from "./MyBricksStore";
    import type { BrickCard } from "./Brick";

    /**
     * "Made by [look] Name" under the hello of a Brick another Brick made for its owner (8 Dec). A tap opens the maker's
     * chat, like the link in the maker's own words. Nothing is shown when Orbit names no maker (it was deleted, or this
     * Brick was made any other way).
     */
    export let brick: BrickCard;

    $: maker = brick.madeBy;
    // The maker's look comes from the person's own list: it is one of their Bricks
    $: look = maker ? ($myBricksStore ?? []).find((one) => one.id === maker.id)?.characterTextureId : null;
</script>

{#if maker}
    <div class="flex items-center gap-2 ps-12 pt-1 pb-2 text-xs text-white/60" data-testid="brickMadeBy">
        <span>{$LL.chat.brick.madeByBrick()}</span>
        <button
            type="button"
            class="flex items-center gap-1.5 rounded-full bg-white/10 hover:bg-white/15 transition-colors ps-0.5 pe-2.5 py-0.5 text-white/85 min-h-7 cursor-pointer border-0"
            data-testid="brickMadeByOpen"
            on:click={() => openBrickChatLink(maker.id).catch((error) => console.error(error))}
        >
            <TopRowAvatar pictureStore={brickPicture(look)} name={maker.name} size="xs" ring={false} />
            <span class="truncate max-w-40">{maker.name}</span>
        </button>
    </div>
{/if}
