<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import type { HomePerson } from "../../../Home/People";
    import { blockPerson } from "../../../Home/Requests";
    import HomeSheet from "../HomeSheet.svelte";

    /** Asked before someone is blocked: what it does, and how it is undone. */
    export let person: HomePerson;

    let busy = false;
    $: words = $LL.home.ask;

    async function block() {
        busy = true;
        try {
            await blockPerson(person);
        } finally {
            busy = false;
        }
    }
</script>

<HomeSheet label={words.blockTitle({ name: person.name })} title={words.blockTitle({ name: person.name })}>
    <p class="uh-mut what">{words.blockText({ name: person.name })}</p>
    <div class="uh-foot">
        <button
            type="button"
            class="uh-cta danger"
            disabled={busy}
            aria-busy={busy}
            data-testid="blockConfirm"
            on:click={block}
        >
            {#if busy}<span class="uh-spin" />{/if}{$LL.home.people.block()}
        </button>
        <button type="button" class="uh-sec" on:click={() => homeSheetStore.back()}>{words.notNow()}</button>
    </div>
</HomeSheet>

<style>
    :global(.uh) .what,
    .what {
        padding: 0 16px 6px;
    }
</style>
