<script lang="ts">
    // A Brick's picture reaches much of the game (it may be a drawn avatar), so it is loaded only when a row has one
    const picture = () => import("../../../Chat/Bricks/BrickPicture.svelte");

    /** A person's Bricks in a row: each one's look, its name and one line under it. */
    export let bricks: { id: string; name: string; look?: string; line?: string }[];
    export let open: (brick: { id: string; name: string }) => void;
</script>

<div class="chips">
    {#each bricks as brick (brick.id)}
        <button type="button" data-testid="brickChip" on:click={() => open(brick)}>
            <span class="look">
                {#await picture() then module}<svelte:component
                        this={module.default}
                        look={brick.look}
                        size={30}
                    />{/await}
            </span>
            <span>
                <b><bdi>{brick.name}</bdi></b>
                {#if brick.line}<small dir="auto">{brick.line}</small>{/if}
            </span>
        </button>
    {/each}
</div>

<style>
    .chips {
        display: flex;
        gap: 9px;
        overflow-x: auto;
        padding-block: 2px;
        scroll-snap-type: x proximity;
    }
    .chips button {
        display: flex;
        flex: none;
        align-items: center;
        gap: 10px;
        max-width: 80%;
        min-height: 56px;
        padding: 9px 14px;
        padding-inline-start: 10px;
        border-radius: 16px;
        text-align: start;
        scroll-snap-align: start;
    }
    span {
        display: grid;
        min-width: 0;
    }
    .look {
        flex: none;
        width: 30px;
        height: 30px;
    }
    b,
    small {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .chips small {
        font-size: 12.5px;
    }
</style>
