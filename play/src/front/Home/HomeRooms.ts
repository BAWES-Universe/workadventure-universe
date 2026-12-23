import { get } from "svelte/store";
import LL from "../../i18n/i18n-svelte";
import { gameManager } from "../Phaser/Game/GameManager";
import { chatSheetLayoutStore } from "../Chat/ChatSheetStore";
import { requestedMicrophoneState } from "../Stores/MediaStore";
import { devicesWereAsked, startDevicesOn } from "./DevicePreview";
import { roomIdOfUrl } from "./HomeStart";
import { comingRoomStore } from "./ChatBeforeRoom";
import { openHomeTab } from "./HomeTabs";
import { closeHomeSheet, homeSheetStore } from "./HomeSheets";
import { homeToastStore } from "./HomeToast";
import { lookingInStore, stopLookingIn } from "./LookIn";

/** On an upright phone a tab lies over the map: going somewhere shows the map. Beside a rail the map is in view anyway. */
function showTheMap(): void {
    if (get(chatSheetLayoutStore)) openHomeTab("map");
}

/** Says which room the player is in now, and whether they can be heard there. */
function sayWhereYouAre(roomName: string | undefined): void {
    const place = get(LL).home.place;
    const microphone = get(requestedMicrophoneState) ? place.microphoneOn() : place.microphoneOff();
    homeToastStore.show(`${roomName ? place.youAreIn({ room: roomName }) : place.youAreInRoom()} ${microphone}`);
}

/** Someone who walks in for the first time on this device says first how they want to be seen and heard. */
function onceReady(roomName: string | undefined, walkIn: () => void): void {
    if (devicesWereAsked()) {
        walkIn();
        return;
    }
    startDevicesOn();
    homeSheetStore.set({
        kind: "ready",
        room: roomName?.trim(),
        walkIn: () => {
            closeHomeSheet();
            walkIn();
        },
    });
}

/** Walk in the room on screen, or the one on its way there: the player is then in it as soon as it is up. */
export function walkInHere(): void {
    const scene = gameManager.tryGetCurrentGameScene();
    if (scene && !scene.isLookingIn) {
        showTheMap();
        return;
    }
    const room = scene?.room ?? get(comingRoomStore)?.room ?? gameManager.currentStartedRoom;
    onceReady(room.roomName, walkIn);
}

function walkIn(): void {
    const scene = gameManager.tryGetCurrentGameScene();
    if (scene) {
        scene.walkIn();
        showTheMap();
        sayWhereYouAre(scene.room.roomName?.trim());
        return;
    }
    // On its way: it says that they walk in, and they are in it once it is up.
    const room = get(comingRoomStore)?.room ?? gameManager.currentStartedRoom;
    walkIntoNext(room.href);
    showTheMap();
}

/** The room that opens next is one to be in, not to look in. */
function walkIntoNext(roomUrl: string): void {
    const roomId = roomIdOfUrl(roomUrl);
    if (roomId !== undefined) stopLookingIn(roomId.replace(/^\//, ""));
}

/** Opens a room while there is none on screen, because the last one did not open. */
function openInstead(roomUrl: string, name: string | undefined): void {
    gameManager
        .openRoomInstead(roomUrl, name)
        .catch((error: unknown) => console.error("Could not open the room", error));
}

/** Tries the room that did not open once more. */
export function tryRoomAgain(): void {
    const coming = get(comingRoomStore);
    if (coming?.failure) openInstead(coming.room.href, coming.room.roomName);
}

/** Leave the room on screen, and go on looking in. An upright phone goes back to the chats. */
export function leaveHere(): void {
    if (get(chatSheetLayoutStore)) openHomeTab("chats");
    homeToastStore.show(get(LL).home.place.youLeft());
    gameManager
        .tryGetCurrentGameScene()
        ?.leaveToLookIn()
        .catch((error: unknown) => console.error("Could not leave the room", error));
}

/**
 * Shows another room. Someone who only looks in goes on looking in there, unless they asked to walk in; someone in a
 * room walks over to the other one, as Explore always did.
 */
export function goToRoom(roomUrl: string, walkIn: boolean, name?: string): void {
    if (walkIn && get(lookingInStore)) onceReady(name, () => goThere(roomUrl, true, name));
    else goThere(roomUrl, walkIn, name);
}

function goThere(roomUrl: string, walkIn: boolean, name?: string): void {
    const scene = gameManager.tryGetCurrentGameScene();
    if (!scene) {
        // Between rooms (an exit already under way) there is none to move: that move wins.
        if (!get(comingRoomStore)?.failure) return;
        if (walkIn) walkIntoNext(roomUrl);
        showTheMap();
        openInstead(roomUrl, name);
        return;
    }
    showTheMap();
    if (scene.roomUrl === roomUrl) {
        if (walkIn) scene.walkIn();
        return;
    }
    if (walkIn && get(lookingInStore)) walkIntoNext(roomUrl);
    scene.goToRoom(roomUrl);
}
