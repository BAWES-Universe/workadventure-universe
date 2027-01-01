import { AvailabilityStatus } from "@workadventure/messages";

// Keep the established Universe Invite policy for both actions, with independent counters.
// https://github.com/BAWES-Universe/workadventure-universe/blob/ef18ab67/play/src/pusher/services/FriendsRings.ts
export const DEFAULT_RING_MS = 30 * 1000;
export const DEFAULT_WAITS_MS = [0, 60 * 1000, 60 * 1000, 5 * 60 * 1000];
export const DEFAULT_FORGET_AFTER_MS = 30 * 60 * 1000;
export const BUSY_STATUSES: AvailabilityStatus[] = [
    AvailabilityStatus.BUSY,
    AvailabilityStatus.DO_NOT_DISTURB,
    AvailabilityStatus.BACK_IN_A_MOMENT,
];
