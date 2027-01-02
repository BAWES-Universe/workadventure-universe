/**
 * The small sign on the Voice button while a line waits and its card can't be seen (approved 31 December 2026): "For me?",
 * answered by saying the bot's name and yes, or by a tap that opens the card. The chat is never opened for it.
 */
import { writable } from "svelte/store";

/** How long the sign shows, the same as the bot takes "name, yes" for a card nobody can see. */
export const VOICE_SIGN_MS = 20_000;

export interface VoiceForMe {
    botSpaceUserId: string;
    botName: string;
    /** Saying the bot's name and yes sends the line. Not so while several wait and nothing says which. */
    byVoice: boolean;
    waiting: number;
    /** Opens the chat on the card: only ever from the person's own tap. */
    open: () => void;
}

export const voiceForMeStore = writable<VoiceForMe | undefined>(undefined);
