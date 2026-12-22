import { writable } from "svelte/store";
import type { HouseRules } from "@workadventure/messages";

/** What the store needs from the room's connection (a RoomConnection), kept small for tests. */
export interface HouseRulesConnection {
    queryHouseRules(): Promise<HouseRules | undefined>;
}

/**
 * The house rules of the room you are in: asked once on the way in, undefined when it has none. The pusher and Orbit
 * enforce them; this is only what the notice and the card say.
 */
export function createHouseRulesStore() {
    const { subscribe, set } = writable<HouseRules | undefined>(undefined);
    let connection: HouseRulesConnection | undefined;

    return {
        subscribe,
        attach(newConnection: HouseRulesConnection): void {
            connection = newConnection;
            set(undefined);
            newConnection
                .queryHouseRules()
                .then((rules) => {
                    // An answer from a room you already left says nothing about this one.
                    if (connection === newConnection) set(rules);
                })
                .catch((e) => console.warn("House rules: could not ask for this room's", e));
        },
        detach(closing: HouseRulesConnection): void {
            if (connection !== closing) return;
            connection = undefined;
            set(undefined);
        },
    };
}

export const houseRulesStore = createHouseRulesStore();
