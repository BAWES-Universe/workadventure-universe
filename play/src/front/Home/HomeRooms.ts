import { get } from "svelte/store";
import { gameManager } from "../Phaser/Game/GameManager";
import { chatSheetLayoutStore } from "../Chat/ChatSheetStore";
import { roomIdOfUrl } from "./HomeStart";
import { openHomeTab } from "./HomeTabs";
import { lookingInStore, stopLookingIn } from "./LookIn";

/** On an upright phone a tab lies over the map: going somewhere shows the map. Beside a rail the map is in view anyway. */
function showTheMap(): void {
    if (get(chatSheetLayoutStore)) openHomeTab("map");
}

/** Walk in the room on screen. */
export function walkInHere(): void {
    gameManager.tryGetCurrentGameScene()?.walkIn();
    showTheMap();
}

/** Leave the room on screen, and go on looking in. */
export function leaveHere(): void {
    gameManager
        .tryGetCurrentGameScene()
        ?.leaveToLookIn()
        .catch((error: unknown) => console.error("Could not leave the room", error));
}

/**
 * Shows another room. Someone who only looks in goes on looking in there, unless they asked to walk in; someone in a
 * room walks over to the other one, as Explore always did.
 */
export function goToRoom(roomUrl: string, walkIn: boolean): void {
    // Between rooms (an exit already under way) there is none to move: that move wins.
    const scene = gameManager.tryGetCurrentGameScene();
    if (!scene) return;
    showTheMap();
    if (scene.roomUrl === roomUrl) {
        if (walkIn) scene.walkIn();
        return;
    }
    const roomId = roomIdOfUrl(roomUrl);
    if (walkIn && get(lookingInStore) && roomId !== undefined) stopLookingIn(roomId.replace(/^\//, ""));
    scene.goToRoom(roomUrl);
}
