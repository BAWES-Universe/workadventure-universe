import { derived, get, writable, type Readable } from "svelte/store";
import type { ChatRoom } from "../../Connection/ChatConnection";
import type { BotFeeling } from "../../Bots/BotMood";
import { callReducer, showsOnACall, startCall, type CallEvent, type CallState } from "./CallSession";

/**
 * The one call a person has at a time (game #2004). One bar follows the person everywhere, so there is one store: asking
 * for a second call while one is live changes nothing. The state is only ever changed by `callReducer`, so the rules in
 * CallSession (hold first, only Resume brings the call back, one card at a time) hold wherever the call is driven from.
 *
 * Time comes in as a function, so a test fixes it.
 */
/** The direct chat a call belongs to: a call is that chat, out loud, so its lines are written there. */
export type CallRoom = Pick<ChatRoom, "id" | "messages" | "pictureStore" | "sendSpoken">;

export interface BotCall {
    botId: string;
    botName: string;
    room?: CallRoom;
    state: CallState;
}

export function createCallStore(clock: () => number = Date.now) {
    const call = writable<BotCall | undefined>(undefined);

    return {
        subscribe: call.subscribe,
        /** Asks for a call. Returns false, and changes nothing, when a call is already live. */
        start(botId: string, botName: string, room?: CallRoom): boolean {
            const current = get(call);
            if (current && current.state.phase !== "ended") return false;
            call.set({ botId, botName, room, state: startCall(clock()) });
            return true;
        },
        send(event: CallEvent): void {
            call.update((current) => (current ? { ...current, state: callReducer(current.state, event) } : current));
        },
        /** The ended call goes away (after its one line is shown). */
        clear(): void {
            call.set(undefined);
        },
    };
}

export const botCallStore = createCallStore();

/** "On a call" for the game to show next to the person's name while the call lasts. Never changes their own status. */
export const onACallStore: Readable<boolean> = derived(botCallStore, ($call) => !!$call && showsOnACall($call.state));

/**
 * True while the call bar is drawn at the top of the call's own chat. The floating bar shows the rest of the time, so
 * there is always exactly one bar for one call.
 */
export const callBarInChatStore = writable(false);

/** Stops the reply the bot is saying right now. Set only while there is one that can be stopped. */
export const callStopSpeakingStore = writable<(() => void) | undefined>(undefined);

/** How the bot felt about its last answer in this call, for the emoji beside its face. */
export const callFeelingStore = writable<BotFeeling | undefined>(undefined);
