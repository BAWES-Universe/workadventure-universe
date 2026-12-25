import { get, readable } from "svelte/store";
import { gameManager } from "../../Phaser/Game/GameManager";
import type { UserProviderMerger } from "../UserProviderMerger/UserProviderMerger";
import type { ChatPeople } from "./ChatPeopleStore";
import { chatPeopleOf, isAwayMember, worldKnowsWoka } from "./ChatPeopleStore";

/** Where the chat finds out about people: the current map's connection and user lists. */
function currentScene() {
    try {
        return gameManager.getCurrentGameScene();
    } catch {
        // No map yet (the chat opened before it loaded): there is no one to ask for.
        return undefined;
    }
}

/** The people the current map's connection has asked Orbit about, for the Woka and name stores to read. */
export function currentChatPeople(): ChatPeople | undefined {
    return chatPeopleOf(currentScene()?.connection);
}

/** What Orbit said about them so far, for a chat that can be up before the room's connection is. */
export function currentChatPeopleStore(): ChatPeople["store"] {
    const people = currentChatPeople();
    if (people) return people.store;
    return readable(new Map(), (set) => {
        let stop: (() => void) | undefined;
        let over = false;
        // The user lists come with the connection.
        currentScene()
            ?.userProviderMerger.then(() => {
                if (!over) stop = currentChatPeople()?.store.subscribe(set);
            })
            .catch((error: unknown) => console.warn("Could not follow the chat's people", error));
        return () => {
            over = true;
            stop?.();
        };
    });
}

/**
 * A direct chat with someone the world does not cover (not in it now, and no saved Woka in its member list): asks
 * Orbit, once, what they look like and are called. Their picture and name then reach the header, the chat list and the
 * Profile page through the same stores as everyone else's. A member of the world who is away is covered by the world's
 * member list, which is read again when it is a couple of minutes old, so their new Woka and name show without a reload.
 */
export function requestChatPerson(chatId: string | undefined): void {
    if (!chatId) return;
    const scene = currentScene();
    if (!scene) return;
    scene.userProviderMerger
        .then((merger: UserProviderMerger) => {
            const people = chatPeopleOf(scene.connection);
            if (!people) return;
            const usersByRoom = get(merger.usersByRoomStore);
            if (!worldKnowsWoka(usersByRoom, chatId)) people.request(chatId);
            else if (isAwayMember(usersByRoom, chatId)) {
                merger
                    .refreshStaleProviders()
                    .catch((error: unknown) => console.warn("Could not read the world's members again", error));
            }
        })
        .catch((error: unknown) => console.warn("Could not look up a chat partner", error));
}
