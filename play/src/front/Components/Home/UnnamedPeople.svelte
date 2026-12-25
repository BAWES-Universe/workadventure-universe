<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { IconUsers } from "@wa-icons";

    /** How many more are in a room than the people listed: someone who only looks in is told no name they don't know. */
    export let count: number;
</script>

{#if count > 0}
    <div class="uh-row k" data-testid="unnamedPeople">
        <span class="uh-pic m" aria-hidden="true"><IconUsers font-size="20" /></span>
        <span class="uh-grow">
            <span class="uh-t1">{$LL.home.place.unnamed(count)}</span>
            <span class="uh-t2 whole">{$LL.home.place.unnamedHint()}</span>
        </span>
    </div>
{/if}

<style>
    .whole {
        white-space: normal;
    }
</style>
