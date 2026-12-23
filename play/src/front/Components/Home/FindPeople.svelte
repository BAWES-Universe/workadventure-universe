<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { inviteUserActivated } from "../../Stores/MenuStore";
    import SheetAction from "./SheetAction.svelte";
    import { IconSearch, IconUserPlus } from "@wa-icons";

    /** For someone with nobody to write to yet. */
</script>

<section aria-label={$LL.home.people.find()} data-testid="findPeople">
    <div class="uh-sh"><h3>{$LL.home.people.find()}</h3></div>
    <div class="uh-box">
        <SheetAction
            icon={IconSearch}
            title={$LL.home.people.findByName()}
            testId="findByName"
            on:click={() => homeSheetStore.set({ kind: "search", query: "" })}
        />
        {#if $inviteUserActivated}
            <SheetAction
                icon={IconUserPlus}
                title={$LL.home.create.invite()}
                hint={$LL.home.create.inviteHint()}
                testId="findInvite"
                on:click={() => homeSheetStore.set({ kind: "invite" })}
            />
        {/if}
    </div>
</section>
