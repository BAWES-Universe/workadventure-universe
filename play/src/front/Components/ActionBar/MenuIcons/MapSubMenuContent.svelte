<script lang="ts">
    import { getContext } from "svelte";
    import { globalMessageVisibleStore, mapEditorMenuVisibleStore, openedMenuStore } from "../../../Stores/MenuStore";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { broadcastPanelOpenStore } from "../../../Stores/BroadcastStore";
    import { mapEditorToolbarInUseStore } from "../../../Stores/MapEditorStore";
    import ActionBarButton from "../ActionBarButton.svelte";
    import { botEditorAvailableStore } from "../../../external-modules/bots/index";
    import AdditionalMenuItems from "./AdditionalMenuItems.svelte";
    import { openBrickEditor, toggleBroadcast, toggleMapEditor } from "./MapTools";
    import { IconMapEditor, IconRobot, IconSpeakerPhone } from "@wa-icons";

    // On a phone these tools sit inside the profile menu rather than in their own Tools menu.
    const inProfileMenu = getContext("profileMenu");

    /** Closes the menu these tools are listed in, whichever one hosts them, so it never stays open behind the tool. */
    function closeMapMenu() {
        openedMenuStore.close(inProfileMenu ? "profileMenu" : "mapMenu");
    }

    function editMap() {
        toggleMapEditor();
        closeMapMenu();
    }

    function editBricks() {
        closeMapMenu();
        openBrickEditor();
    }

    function broadcast() {
        // The card that is open closes, and the menu stays.
        if (!$broadcastPanelOpenStore) closeMapMenu();
        toggleBroadcast();
    }
</script>

<!-- "Look around the map" is not listed here: the zoom column's map button opens it. The editor shows as active only
     while its own tools are in use, not while looking around (which runs on the editor engine underneath). -->
{#if $mapEditorMenuVisibleStore}
    <ActionBarButton
        on:click={editMap}
        label={$LL.actionbar.mapEditor()}
        state={$mapEditorToolbarInUseStore ? "active" : "normal"}
    >
        <IconMapEditor font-size="20" />
    </ActionBarButton>
{/if}
{#if $botEditorAvailableStore && $mapEditorMenuVisibleStore}
    <ActionBarButton on:click={editBricks} label={$LL.actionbar.botEditor()}>
        <IconRobot font-size="20" />
    </ActionBarButton>
{/if}
{#if $globalMessageVisibleStore}
    <ActionBarButton
        on:click={broadcast}
        label={$LL.broadcast.menu()}
        state={$broadcastPanelOpenStore ? "open" : "normal"}
        dataTestId="broadcast-menu"
    >
        <IconSpeakerPhone font-size="20" />
    </ActionBarButton>
{/if}

<AdditionalMenuItems menu="buildMenu" />
