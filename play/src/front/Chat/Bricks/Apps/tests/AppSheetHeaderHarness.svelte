<script lang="ts">
    import AppSheet from "../AppSheet.svelte";

    /** Only for the test: an AppSheet with something in its header slot, the way the Send to sheet uses it. */
    export let closeLabel: string | undefined = "Close";
</script>

<AppSheet title="Sheet" onClose={() => undefined} {closeLabel}>
    <svelte:fragment slot="header"><div data-testid="about">A long document title</div></svelte:fragment>
</AppSheet>
