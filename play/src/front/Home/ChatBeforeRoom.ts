import { writable } from "svelte/store";

/**
 * On the home screen the chats are up while the room beside them is still loading: true from the moment the chats can
 * be shown until the room is there (or something else takes the screen). Anything that asks for "the current scene" then
 * gets the room's scene as it is, not started or not connected yet (GameManager.getCurrentGameScene).
 */
export const chatBeforeRoomStore = writable(false);
