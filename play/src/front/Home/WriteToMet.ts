import { get } from "svelte/store";
import { openDirectChatRoom } from "../Chat/Utils";

/**
 * The chat with someone met in the room, by their chat address: a stranger is asked first, as in the lists of the home.
 * What the home does about people is loaded when it is needed: it knows the game, which starts here.
 */
export function writeToMet(chatId: string): void {
    Promise.all([import("./People"), import("./PersonActions")])
        .then(async ([{ homePeopleStore }, { writeTo }]) => {
            const person = get(homePeopleStore).online.find((other) => other.chatId === chatId);
            if (person) await writeTo(person);
            else await openDirectChatRoom(chatId);
        })
        .catch((error: unknown) => console.error("Could not open the chat", error));
}
