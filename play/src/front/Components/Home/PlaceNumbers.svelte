<script lang="ts">
    /** A few numbers about a place, side by side: how many are there now, its visits, its busiest hour. */
    interface PlaceNumber {
        name: string;
        value: string;
        /** People are there this moment. */
        live?: boolean;
        /** Where the number is explained. */
        run?: () => void;
    }
    /** Until they are known, their room is kept so nothing moves when they come. */
    export let numbers: PlaceNumber[] | undefined;
    /** The second one has the longer name. */
    export let wide = false;
</script>

<div class="uh-mx4" class:wide data-testid="placeNumbers">
    {#each numbers ?? [0, 1, 2, 3] as number, i (i)}
        {#if typeof number === "number"}
            <span aria-hidden="true"><b class="uh-sk bone" /><small>&nbsp;</small></span>
        {:else if number.run}
            <button type="button" on:click={number.run}>
                <b
                    >{#if number.live}<span class="uh-dot" />{/if}{number.value}</b
                ><small>{number.name}</small>
            </button>
        {:else}
            <span
                ><b
                    >{#if number.live}<span class="uh-dot" />{/if}{number.value}</b
                ><small>{number.name}</small></span
            >
        {/if}
    {/each}
</div>

<style>
    .bone {
        width: 34px;
        height: 16px;
        margin: 3px auto 2px;
    }
</style>
