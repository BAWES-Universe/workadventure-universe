<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { appIcon } from "./AppIcon";
    import AppRow from "./AppRow.svelte";
    import type { MyShareable } from "./MapShare";

    /** "Your connected Apps" on a map Brick: the ones it does not have yet, each with Add. Shows nothing when there are none. */
    export let apps: MyShareable[];
    export let onAdd: (app: MyShareable) => void;

    $: words = $LL.chat.brick.apps.mapBot;
</script>

{#if apps.length > 0}
    <div data-testid="map-your-apps">
        <span class="sec">{words.yourApps()}</span>
        {#each apps as app (app.connectionId)}
            <AppRow title={app.name} icon={appIcon(app.name)} hint={words.yourAccount()} testId="map-your-app">
                <PageButton go testId="map-your-app-add" on:click={() => onAdd(app)}>{words.addShared()}</PageButton>
            </AppRow>
        {/each}
    </div>
{/if}

<style>
    div {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .sec {
        padding: 6px 8px 0;
        font-size: 12.5px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
