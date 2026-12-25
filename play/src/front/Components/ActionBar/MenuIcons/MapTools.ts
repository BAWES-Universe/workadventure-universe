import { get } from "svelte/store";
import { analyticsClient } from "../../../Administration/AnalyticsClient";
import { openBotEditorFromMenu } from "../../../external-modules/bots/index";
import { gameManager } from "../../../Phaser/Game/GameManager";
import { broadcastPanelOpenStore, toggleBroadcastPanel } from "../../../Stores/BroadcastStore";
import { isCalendarVisibleStore } from "../../../Stores/CalendarStore";
import { chatVisibilityStore } from "../../../Stores/ChatStore";
import { mapEditorModeStore } from "../../../Stores/MapEditorStore";
import { modalIframeStore, modalVisibilityStore } from "../../../Stores/ModalStore";
import { isTodoListVisibleStore } from "../../../Stores/TodoListStore";

/** The tools that act on the map: in the bar's Tools menu, the profile menu on a phone, and the place's own sheet. */

export function toggleMapEditor(): void {
    const open = get(mapEditorModeStore);
    if (open) gameManager.getCurrentGameScene().getMapEditorModeManager().equipTool(undefined);
    analyticsClient.toggleMapEditor(!open);
    mapEditorModeStore.switchMode(!open);
    isTodoListVisibleStore.set(false);
    isCalendarVisibleStore.set(false);
}

/** The Brick editor is a tool inside the map editor's sidebar: the module waits for the sidebar, then opens it. */
export function openBrickEditor(): void {
    if (!get(mapEditorModeStore)) toggleMapEditor();
    openBotEditorFromMenu();
}

/**
 * Broadcast: reach everyone at once (a message, a voice note, going live). The card opens over the map; the game and the
 * bar stay usable, so only the windows it would hide under close.
 */
export function toggleBroadcast(): void {
    if (get(broadcastPanelOpenStore)) {
        broadcastPanelOpenStore.set(false);
        return;
    }
    chatVisibilityStore.set(false);
    modalVisibilityStore.set(false);
    modalIframeStore.set(null);
    mapEditorModeStore.switchMode(false);
    toggleBroadcastPanel();
}
