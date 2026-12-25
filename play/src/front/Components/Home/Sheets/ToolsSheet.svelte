<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { botEditorAvailableStore } from "../../../external-modules/bots/index";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { openHomeTab } from "../../../Home/HomeTabs";
    import { getAdditionalMenuItemStore } from "../../../Stores/AdditionalItemsMenuStore";
    import { broadcastPanelOpenStore } from "../../../Stores/BroadcastStore";
    import { globalMessageVisibleStore, mapEditorMenuVisibleStore } from "../../../Stores/MenuStore";
    import AdditionalMenuItems from "../../ActionBar/MenuIcons/AdditionalMenuItems.svelte";
    import { openBrickEditor, toggleBroadcast, toggleMapEditor } from "../../ActionBar/MenuIcons/MapTools";
    import HomeSheet from "../HomeSheet.svelte";
    import SheetAction from "../SheetAction.svelte";
    import { IconMapEditor, IconRobot, IconSpeakerPhone } from "@wa-icons";

    /** The tools that act on the map: only the ones this player may use here. */

    // A map's script can add its own.
    const added = getAdditionalMenuItemStore("buildMenu");

    $: words = $LL.home.place;
    $: nothing = !$globalMessageVisibleStore && !$mapEditorMenuVisibleStore && $added.size === 0;

    // They work on the map: nothing lies over it.
    function use(tool: () => void) {
        homeSheetStore.set(undefined);
        if ($chatSheetLayoutStore) openHomeTab("map");
        tool();
    }

    function broadcast() {
        if (!$broadcastPanelOpenStore) toggleBroadcast();
    }
</script>

<HomeSheet label={words.mapTools()} title={words.mapTools()}>
    {#if nothing}
        <div class="uh-none"><p>{words.noTools()}</p></div>
    {/if}
    {#if $globalMessageVisibleStore}
        <SheetAction
            icon={IconSpeakerPhone}
            color="#f08a70"
            title={words.broadcast()}
            hint={words.broadcastHint()}
            testId="toolBroadcast"
            on:click={() => use(broadcast)}
        />
    {/if}
    {#if $mapEditorMenuVisibleStore}
        <SheetAction
            icon={IconMapEditor}
            title={words.editor()}
            hint={words.editorHint()}
            testId="toolMapEditor"
            on:click={() => use(toggleMapEditor)}
        />
        {#if $botEditorAvailableStore}
            <SheetAction
                icon={IconRobot}
                title={words.brickEditor()}
                hint={words.brickEditorHint()}
                testId="toolBrickEditor"
                on:click={() => use(openBrickEditor)}
            />
        {/if}
    {/if}
    <div class="added"><AdditionalMenuItems menu="buildMenu" /></div>
</HomeSheet>

<style>
    .added {
        padding: 0 16px;
    }
</style>
