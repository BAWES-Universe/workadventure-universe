import type { Readable, Unsubscriber } from "svelte/store";
import { derived, readable } from "svelte/store";
import { unopenedBrickCountOf } from "../Chat/Bricks/BrickChat";
import { unreadCountOf } from "../Chat/Stores/UnreadCount";
import { gameManager } from "../Phaser/Game/GameManager";
import { whenGameScene } from "../Phaser/Game/WhenGameScene";
import { gameSceneIsLoadedStore } from "../Stores/GameSceneStore";

const savedChats = readable(0, (set) => {
    let stopped = false;
    let stop: Unsubscriber | undefined;
    gameManager
        .getChatConnection()
        .then((connection) => {
            if (stopped) return;
            stop = derived(
                [unreadCountOf(connection), unopenedBrickCountOf(connection)],
                ([$messages, $newBricks]) => $messages + $newBricks
            ).subscribe(set);
        })
        .catch((error: unknown) => console.error("Could not count the unread chats", error));
    return () => {
        stopped = true;
        stop?.();
    };
});

// The chat with the people nearby belongs to the map: another room has another one.
const nearbyChat = readable(0, (set) => {
    let stop: Unsubscriber | undefined;
    const stopWatching = gameSceneIsLoadedStore.subscribe((loaded) => {
        stop?.();
        stop = undefined;
        set(0);
        if (loaded) stop = whenGameScene((scene) => scene.proximityChatRoom.unreadNotificationCount.subscribe(set));
    });
    return () => {
        stopWatching();
        stop?.();
    };
});

/** What the Chats tab counts, the same as the chat button: unread messages, Bricks never opened, and people nearby. */
export const homeUnreadCountStore: Readable<number> = derived(
    [savedChats, nearbyChat],
    ([$saved, $nearby]) => $saved + $nearby
);
