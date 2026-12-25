<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { logOut } from "../../ActionBar/MenuIcons/ProfileActions";
    import HomeSheet from "../HomeSheet.svelte";

    $: words = $LL.home.you;
</script>

<HomeSheet label={words.logoutAsk()} title={words.logoutAsk()}>
    <p class="uh-mut hint">{words.logoutHint()}</p>
    <div class="uh-foot">
        <button type="button" class="uh-cta danger" data-testid="logOutConfirm" on:click={logOut}>
            {words.logout()}
        </button>
        <button type="button" class="uh-sec" on:click={() => homeSheetStore.set(undefined)}>{words.stay()}</button>
    </div>
</HomeSheet>

<style>
    .hint {
        padding: 0 16px 10px;
    }
</style>
