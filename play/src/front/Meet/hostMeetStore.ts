import { writable } from "svelte/store";
import { MEET_PAGE_PREFIX } from "@workadventure/shared-utils/src/Meet/meet";

export interface HostMeet {
    code: string;
    link: string;
}

/** The private call whose screen this person has open, if any. */
export const hostMeetStore = writable<HostMeet | undefined>(undefined);

/** The link to a call, on the address this person is playing at. The code follows "#" (see MEET_PAGE_PREFIX). */
export function meetLink(code: string, origin: string = window.location.origin): string {
    return new URL(`${MEET_PAGE_PREFIX}#${encodeURIComponent(code)}`, origin).toString();
}
