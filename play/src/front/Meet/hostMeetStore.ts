import { writable } from "svelte/store";

export interface HostMeet {
    code: string;
    link: string;
}

/** The private call whose screen this person has open, if any. */
export const hostMeetStore = writable<HostMeet | undefined>(undefined);

/** The link to a call, on the address this person is playing at. */
export function meetLink(code: string, origin: string = window.location.origin): string {
    return new URL(`/meet/${encodeURIComponent(code)}`, origin).toString();
}
