<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { givenRoleWord } from "../../../Home/OrbitPlaces";
    import type { GivenRole } from "../../../Home/UniverseInvite";
    import { universeInviteStore } from "../../../Home/UniverseInvite";
    import HomeSheet from "../HomeSheet.svelte";
    import RoleName from "../RoleName.svelte";

    /** What the person you invite will be: a member, or more than that. */

    $: words = $LL.home.space;
    $: ({ roles, role } = $universeInviteStore);
    $: about = { owner: "", member: words.roleMember(), editor: words.roleEditor(), admin: words.roleAdmin() };
    // Everyone who joins is a member, so that one comes first, then the closest to it.
    $: choices = [undefined, ...roles] as Array<GivenRole | undefined>;

    function choose(role: GivenRole | undefined) {
        universeInviteStore.giveRole(role);
        homeSheetStore.back();
    }
</script>

<HomeSheet label={words.roleTitle()} title={words.roleTitle()}>
    <div class="uh-scroll roles">
        <div class="uh-box" role="radiogroup" aria-label={words.roleTitle()}>
            {#each choices as choice (choice?.id)}
                {@const word = choice ? givenRoleWord(choice) : "member"}
                <button
                    type="button"
                    class="uh-row k"
                    role="radio"
                    aria-checked={choice?.id === role?.id}
                    data-testid="universeInviteRoleChoice"
                    on:click={() => choose(choice)}
                >
                    <span class="radio" />
                    <span class="uh-grow name">
                        <RoleName role={word} own={choice} />
                        {#if word}<span class="uh-t2">{about[word]}</span>{/if}
                    </span>
                </button>
            {/each}
        </div>
    </div>
</HomeSheet>

<style>
    .roles {
        padding-bottom: 16px;
    }
    .radio {
        flex: none;
        width: 22px;
        height: 22px;
        border-radius: 11px;
        box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.35) inset;
    }
    [aria-checked="true"] .radio {
        background: #fff;
        box-shadow: 0 0 0 7px #a78bfa inset;
    }
    .name :global(.uh-role) {
        font-size: 15px;
    }
    .uh-t2 {
        display: block;
        white-space: normal;
    }
</style>
