<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { IconPlus, IconSearch } from "@wa-icons";

    /** The top of Chats and Space: the one search for everything, and the plus that starts anything new. */
    export let placeholder: string;
    export let testId: string;
</script>

<div class="uh-find" class:up={$chatSheetLayoutStore}>
    <button
        type="button"
        class="uh-sb"
        data-testid={testId}
        on:click={() => homeSheetStore.set({ kind: "search", query: "" })}
    >
        <IconSearch font-size="20" aria-hidden="true" />
        <span class="uh-t1">{placeholder}</span>
    </button>
    <button
        type="button"
        class="uh-ib g"
        aria-label={$LL.home.create.title()}
        title={$LL.home.create.title()}
        data-testid="homeNew"
        on:click={() => homeSheetStore.set({ kind: "new" })}
    >
        <IconPlus font-size="20" />
    </button>
</div>

<style>
    .uh-sb .uh-t1 {
        font-size: 15px;
        font-weight: 400;
    }
</style>
