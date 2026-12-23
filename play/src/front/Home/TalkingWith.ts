import type { Unsubscriber } from "svelte/store";
import { readable } from "svelte/store";
import { gameManager } from "../Phaser/Game/GameManager";
import { gameSceneIsLoadedStore } from "../Stores/GameSceneStore";

/** The names of who the player is in a bubble or a meeting with, themselves left out. */
export const talkingWithStore = readable<string[]>([], (set) => {
    let stopParticipants: Unsubscriber | undefined;
    let generation = 0;
    const stopScene = gameSceneIsLoadedStore.subscribe((loaded) => {
        const mine = ++generation;
        stopParticipants?.();
        stopParticipants = undefined;
        set([]);
        const scene = loaded ? gameManager.tryGetCurrentGameScene() : undefined;
        if (!scene) return;
        scene
            .proximityChatRoomPromise()
            .then((room) => {
                if (mine !== generation) return;
                stopParticipants = room.participants.subscribe((people) => set(people.map((person) => person.name)));
            })
            .catch((error: unknown) => console.error("Could not read who the player is talking with", error));
    });
    return () => {
        generation++;
        stopParticipants?.();
        stopScene();
    };
});
