<script lang="ts">
    // Test fixture for ComputerStopDialog.test.ts: the chat side panel closing around the Watch host, as ChatSidebar does
    import BrickScreenHost from "../Computer/BrickScreenHost.svelte";
    export let open = true;
</script>

{#if open}
    <section data-testid="chatAround">
        <BrickScreenHost />
    </section>
{/if}
