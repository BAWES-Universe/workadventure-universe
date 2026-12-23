<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import BackgroundPanel from "../../ActionBar/BackgroundPanel.svelte";
    import HomeSheet from "../HomeSheet.svelte";

    /** What people see behind you. */
</script>

<HomeSheet label={$LL.home.looks.background()} title={$LL.home.looks.background()}>
    <div class="uh-scroll panel"><BackgroundPanel /></div>
</HomeSheet>

<style>
    .panel {
        padding: 0 12px 12px;
    }
</style>
