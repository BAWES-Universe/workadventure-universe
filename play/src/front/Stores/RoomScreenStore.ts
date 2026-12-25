import { writable } from "svelte/store";

export type RoomScreen = "name" | "avatar" | "companion";

/**
 * The name, avatar or companion screen open on top of the room (from the profile menu), or undefined. The room keeps
 * running underneath: nobody sees you leave, and your microphone and camera are not touched.
 */
export const roomScreenStore = writable<RoomScreen | undefined>(undefined);
