import type { Readable } from "svelte/store";

/**
 * How a conversation shows who wrote what. In the home's tabs each message is a bubble of its own with its time in it;
 * with several people in the chat the first of a run says who wrote it. Without the tabs (undefined) the name and the
 * time stand over a run, beside the avatar.
 */
export type ConversationLook = "direct" | "group" | undefined;

export const CONVERSATION_LOOK_CONTEXT = Symbol("conversationLook");
export type ConversationLookStore = Readable<ConversationLook>;
