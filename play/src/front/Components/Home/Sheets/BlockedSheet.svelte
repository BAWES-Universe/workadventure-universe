<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { friendsStore } from "../../../Chat/Stores/FriendsStore";
    import { unblockNamed } from "../../../Home/PersonActions";
    import HomeSheet from "../HomeSheet.svelte";
    import Face from "../Face.svelte";

    /** Who you blocked, each with the way back. */

    let busy: string | undefined;
    $: words = $LL.home.settings;
    $: blocked = $friendsStore.status === "signedOut" ? [] : $friendsStore.list?.blocked ?? [];

    async function unblock(uuid: string, name: string) {
        busy = uuid;
        try {
            await unblockNamed(uuid, name);
        } finally {
            busy = undefined;
        }
    }
</script>

<HomeSheet label={words.blockedPeople()} title={words.blockedPeople()}>
    <div class="uh-scroll" data-testid="blockedPeople">
        {#each blocked as person (person.uuid)}
            <div class="uh-row k">
                <Face person={{ woka: [], online: false }} dot={false} />
                <span class="uh-grow">
                    <span class="uh-t1">{person.name}</span>
                    <span class="uh-t2">{$LL.home.people.blockedOne()}</span>
                </span>
                <button
                    type="button"
                    class="uh-sec s"
                    aria-label="{$LL.home.people.unblock()}: {person.name}"
                    disabled={busy === person.uuid}
                    on:click={() => unblock(person.uuid, person.name)}
                >
                    {$LL.home.people.unblock()}
                </button>
            </div>
        {:else}
            <p class="uh-mut none">{words.nobodyBlockedYet()}</p>
        {/each}
    </div>
</HomeSheet>

<style>
    .none {
        margin: 0;
        padding: 4px 16px 12px;
    }
</style>
