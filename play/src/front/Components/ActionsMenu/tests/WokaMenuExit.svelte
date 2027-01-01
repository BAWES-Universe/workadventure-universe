<script lang="ts">
    import { fly } from "svelte/transition";
    import { wokaMenuStore } from "../../../Stores/WokaMenuStore";
    import WokaMenu from "../WokaMenu.svelte";
</script>

<!-- MainLayout holds the outgoing card while it slides away. -->
{#if $wokaMenuStore}
    <div transition:fly={{ x: 210, duration: 500 }}>
        <WokaMenu />
    </div>
{/if}
