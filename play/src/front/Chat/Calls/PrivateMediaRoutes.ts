import { derived, writable, type Readable } from "svelte/store";
import type { LocalStreamStoreValue } from "../../Stores/MediaStore";

/** A private call takes all three routes together. An empty space name parks them during a handoff. */
export type PrivateGate = {
    owner: "private";
    spaceName: string;
    muted: boolean;
    camera: boolean;
    screen: boolean;
};

export const privateGate = writable<PrivateGate | undefined>(undefined);

export function isPrivateSpace(name: string): boolean {
    return name.startsWith("private-call-");
}

/** Even a slow leave must not let a retired private space see the person's room media. */
export function inConversation(name: string, call: PrivateGate | undefined): boolean {
    return call ? !!call.spaceName && name === call.spaceName : !isPrivateSpace(name);
}

export function routedCameraState(name: string, requested: Readable<boolean>): Readable<boolean> {
    return derived(
        [requested, privateGate],
        ([on, call]) => on && inConversation(name, call) && (!call || call.camera)
    );
}

/** Screen video and tab audio go through a separate peer. Filter both before creating that peer. */
export function routedScreen(name: string, source: Readable<LocalStreamStoreValue>): Readable<LocalStreamStoreValue> {
    return derived(
        [source, privateGate],
        ([state, call]): LocalStreamStoreValue =>
            inConversation(name, call) && (!call || call.screen) ? state : { type: "success", stream: undefined }
    );
}
