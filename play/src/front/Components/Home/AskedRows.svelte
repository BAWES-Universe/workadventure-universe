<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { askedToChatStore } from "../../Home/Requests";
    import Face from "./Face.svelte";

    /** The people you asked to chat who have not answered: no chat with them exists yet, only your one message. */
</script>

{#each [...$askedToChatStore.values()] as asked (asked.id)}
    <button
        type="button"
        class="uh-row"
        data-testid="askedRow"
        on:click={() => homeSheetStore.set({ kind: "ask", person: asked.person })}
    >
        <Face person={asked.person} size="l" />
        <span class="uh-grow">
            <span class="uh-t1">{asked.person.name}</span>
            <span class="uh-t2">{$LL.home.ask.waiting()}</span>
        </span>
    </button>
{/each}
