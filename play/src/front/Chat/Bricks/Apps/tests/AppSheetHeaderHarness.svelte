<script lang="ts">
    import AppSheet from "../AppSheet.svelte";

    /** Only for the test: an AppSheet with something in its header slot, the way the Send to sheet uses it. */
    export let closeLabel: string | undefined = "Close";
    /** The header slot is there but shows nothing, as the Send to sheet's does without an `about` */
    export let empty = false;
</script>

<AppSheet title="Sheet" onClose={() => undefined} {closeLabel}>
    <svelte:fragment slot="header"
        >{#if !empty}<div data-testid="about">A long document title</div>{/if}</svelte:fragment
    >
</AppSheet>
