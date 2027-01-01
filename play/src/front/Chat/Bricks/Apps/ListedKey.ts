import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import type { ConnectResult } from "./ConnectApp";

/**
 * Connecting an App of Orbit's list that takes each person's own key: there is no sign-in page, so a sheet asks for the key. The
 * Apps page and a Brick's card in a chat both ask through here and wait for the answer; `KeySheetHost` draws the sheet. The key
 * itself never passes through this file.
 */
export interface ListedKeyAsk {
    key: string;
    name: string;
    /** Ends the wait: connected, or the sheet was closed */
    done: (result: ConnectResult) => void;
}

const open = writable<ListedKeyAsk | undefined>(undefined);
export const listedKeyOpen: Readable<ListedKeyAsk | undefined> = { subscribe: open.subscribe };

export function askListedKey(app: { key: string; name: string }): Promise<ConnectResult> {
    return new Promise((resolve) => {
        open.update((before) => {
            // One sheet at a time: a second ask ends the first
            before?.done({ status: "stopped" });
            let answered = false;
            const ask: ListedKeyAsk = {
                key: app.key,
                name: app.name,
                done: (result) => {
                    if (answered) return;
                    answered = true;
                    open.update((now) => (now === ask ? undefined : now));
                    resolve(result);
                },
            };
            return ask;
        });
    });
}
