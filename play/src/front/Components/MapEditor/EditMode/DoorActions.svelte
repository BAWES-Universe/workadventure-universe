<script lang="ts">
    // Settings, Turn and Delete under the door picked on the map. Moving it is a drag on the door itself.
    import { fade } from "svelte/transition";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type { DoorEditorTool } from "../../../Phaser/Game/MapEditor/Tools/DoorEditorTool";
    import { doorScreenBoxStore, doorSelectedStore } from "../../../Stores/DoorStore";
    import { mapEditorVisibilityStore } from "../../../Stores/MapEditorStore";
    import { IconRefresh, IconSettings, IconTrash } from "@wa-icons";

    let width = 0;
    let height = 0;
    let parentWidth = 0;
    let parentHeight = 0;
    let root: HTMLElement;

    $: box = $doorScreenBoxStore;
    $: if (box && root) {
        parentWidth = root.parentElement?.clientWidth ?? window.innerWidth;
        parentHeight = root.parentElement?.clientHeight ?? window.innerHeight;
    }
    $: left = box ? Math.min(Math.max(8, box.x + box.width / 2 - width / 2), parentWidth - width - 8) : 0;
    // Under the door; over it when there is no room below.
    $: below = box ? box.y + box.height + 12 : 0;
    $: top = box && below + height > parentHeight - 90 ? Math.max(70, box.y - height - 40) : below;

    function tool(): DoorEditorTool | undefined {
        return gameManager.tryGetCurrentGameScene()?.getMapEditorModeManager()?.currentlyActiveTool as
            | DoorEditorTool
            | undefined;
    }
</script>

<div
    bind:this={root}
    bind:offsetWidth={width}
    bind:offsetHeight={height}
    class="em-actions u-surface pointer-events-auto"
    style="left: {left}px; top: {top}px;"
    transition:fade={{ duration: 120 }}
    data-testid="door-actions"
>
    <button type="button" class="em-act" on:click={() => mapEditorVisibilityStore.set(!$mapEditorVisibilityStore)}>
        <IconSettings font-size="18" />{$LL.mapEditor.edit.doors.actions.settings()}
    </button>
    <button type="button" class="em-act" on:click={() => $doorSelectedStore && tool()?.turnDoor($doorSelectedStore)}>
        <IconRefresh font-size="18" />{$LL.mapEditor.edit.doors.actions.turn()}
    </button>
    <button
        type="button"
        class="em-act em-act-del"
        on:click={() => $doorSelectedStore && tool()?.deleteDoor($doorSelectedStore)}
    >
        <IconTrash font-size="18" />{$LL.mapEditor.edit.doors.actions.delete()}
    </button>
</div>

<style>
    .em-actions {
        position: absolute;
        display: flex;
        gap: 2px;
        padding: 5px;
        border-radius: 999px;
        color: #fff;
        z-index: 1;
    }
    .em-act {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
        width: 54px;
        margin: 0;
        padding: 5px 0;
        border: 0;
        border-radius: 999px;
        background: transparent;
        font: inherit;
        font-size: 10.5px;
        font-weight: 600;
        line-height: 1;
        color: #fff;
        cursor: pointer;
    }
    @media (hover: hover) {
        .em-act:hover {
            background: rgba(255, 255, 255, 0.08);
        }
    }
    .em-act-del {
        color: #f7a48f;
    }
</style>
