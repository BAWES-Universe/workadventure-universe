import { createHash } from "node:crypto";

/**
 * The id a person is saved under and known by outside this server: never their email (BAWES-Universe/workadventure-universe-admin#505).
 *
 * A signed-in person's id can be their email (the sign-in could not be checked, or the account's own id is one). The
 * game and Orbit's account lookups keep using it as it came; what is saved, matched against a saved record or sent to a
 * tool server uses this. It is the same guest id Orbit makes (its `storedPlayerId`), so both sides name a person alike.
 */
export function playerIdOf(id: string): string {
    if (!/^[^@\s]+@[^@\s]+$/.test(id)) return id;
    return `unverified-${createHash("sha256").update(id).digest("hex").slice(0, 32)}`;
}

/** Tells Orbit this server matches people by playerIdOf, so a Forget may name them that way. */
export const SAVED_IDS_HEADERS = { "x-player-ids": "saved" } as const;
