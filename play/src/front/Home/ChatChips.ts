import { writable } from "svelte/store";

/** What the chips over the chats narrow them to. People lists everyone, whether there is a chat with them or not. */
export const CHAT_CHIPS = ["all", "unread", "people", "bricks", "groups"] as const;
export type ChatChip = (typeof CHAT_CHIPS)[number];

/** The chip that is on, for as long as the page is. */
export const chatChipStore = writable<ChatChip>("all");
