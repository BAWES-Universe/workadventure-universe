<script lang="ts">
    import { fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { copySeen, savedCopyStore } from "../../Stores/SavedCopyStore";
    import type { ArtifactCard } from "../../Artifacts/artifactCard";
    import { openArtifactFromCard } from "../../Artifacts/openArtifact";
    import { IconCheck, IconX } from "@wa-icons";

    function open(card: ArtifactCard) {
        copySeen(card.id);
        openArtifactFromCard(card, undefined);
    }
</script>

{#if $savedCopyStore}
    {@const card = $savedCopyStore}
    <!-- Where "Link copied" sits (top centre). It stays until it is opened or put away, and nothing opens by itself. -->
    <div
        class="pointer-events-none fixed inset-x-0 top-[calc(12px+env(safe-area-inset-top))] z-[2100] flex justify-center md:top-[88px]"
    >
        <div
            class="saved-copy u-surface pointer-events-auto box-border flex min-w-0 max-w-[calc(100vw-1.5rem)] items-center gap-2 rounded-full py-1 pe-1 ps-3 text-sm font-semibold text-white"
            role="status"
            aria-live="polite"
            transition:fly={{ y: -12, duration: 180 }}
            data-testid="savedCopyToast"
        >
            <IconCheck class="flex-none text-[#4ade80]" font-size="17" aria-hidden="true" />
            <span class="min-w-0">{$LL.chat.artifacts.copySavedInYours()}</span>
            <button
                type="button"
                class="m-0 min-h-8 flex-none rounded-full border-0 bg-transparent px-2 text-sm font-semibold text-[#c4b5fd]"
                data-testid="savedCopyOpen"
                on:click={() => open(card)}>{$LL.cowebsite.open()}</button
            >
            <button
                type="button"
                class="m-0 flex h-8 w-8 flex-none items-center justify-center rounded-full border-0 bg-transparent p-0 text-white/70"
                aria-label={$LL.cowebsite.close()}
                data-testid="savedCopyClose"
                on:click={() => copySeen(card.id)}><IconX font-size="16" /></button
            >
        </div>
    </div>
{/if}

<style>
    .saved-copy {
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .saved-copy button {
        font-family: inherit;
        cursor: pointer;
    }
</style>
