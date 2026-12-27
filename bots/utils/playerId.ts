import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * The id a person is saved under and known by outside this server: never their email (BAWES-Universe/workadventure-universe-admin#505).
 *
 * A signed-in person's id can be their email (the sign-in could not be checked, or the account's own id is one). The
 * game and Orbit's account lookups keep using it as it came; what is saved or matched against a saved record uses this
 * (a tool server is given `toolPlayerIdOf`). It is the same guest id Orbit makes (its `storedPlayerId`), so both sides name a person alike.
 */
export function playerIdOf(id: string): string {
    if (!/^[^@\s]+@[^@\s]+$/.test(id)) return id;
    return `unverified-${createHash("sha256").update(id).digest("hex").slice(0, 32)}`;
}

/** Tells Orbit this server matches people by playerIdOf, so a Forget may name them that way. */
export const SAVED_IDS_HEADERS = { "x-player-ids": "saved" } as const;

/** Stands in where no secret is set, so an id can still not be worked out. */
let processKey: string | undefined;

/**
 * The player_id a tool server or connected App is given. An account or guest id goes as it is. An id made from an email is
 * sealed with this deployment's secret, so that having the address does not give the id, and each server gets its own.
 */
export function toolPlayerIdOf(id: string, serverUrl: string): string {
    const saved = playerIdOf(id);
    // A guest an App is used for on somebody else's word comes as "guest:<id>", and that id can be one made from an email too
    if (!/^(guest:)?unverified-/.test(saved)) return saved;
    const secret = process.env.SECRET_KEY || process.env.BOT_SERVICE_TOKEN || (processKey ??= randomBytes(32).toString("hex"));
    let server = serverUrl;
    try {
        server = new URL(serverUrl).origin;
    } catch {
        // Not an address: the text as it is names the server
    }
    return `player-${createHmac("sha256", secret).update(`tool-player-id\n${server}\n${saved}`).digest("hex").slice(0, 32)}`;
}
