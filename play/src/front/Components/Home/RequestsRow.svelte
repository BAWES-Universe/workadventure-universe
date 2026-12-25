<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { contactRequestsStore } from "../../Home/Requests";
    import { IconUsersPlus } from "@wa-icons";

    /** One line on top of the chats while someone you don't know waits for an answer. */

    $: names = [...new Set($contactRequestsStore.map(({ person }) => person.name))].join(", ");
</script>

{#if $contactRequestsStore.length > 0}
    <button
        type="button"
        class="uh-row"
        data-testid="requestsRow"
        on:click={() => homeSheetStore.set({ kind: "requests" })}
    >
        <span class="uh-pic asking" aria-hidden="true"><IconUsersPlus font-size="22" /></span>
        <span class="uh-grow">
            <span class="uh-t1">{$LL.home.requests.title()}</span>
            <span class="uh-t2 names">{names}</span>
        </span>
        <span class="uh-count">{$contactRequestsStore.length}</span>
    </button>
{/if}

<style>
    .asking {
        background: rgba(134, 41, 252, 0.38);
        color: #d9ccff;
    }
    .names {
        color: #fff;
    }
</style>
