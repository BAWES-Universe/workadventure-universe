import { createHmac } from "crypto";
import { SECRET_KEY } from "../enums/EnvironmentVariable";

/**
 * The id a connection goes by in spaces. Everybody in the world is sent it, so it must not say which room it is: its
 * first part stands for the room without naming it (keyed, so an address cannot be guessed and checked), and its last
 * is the avatar's id there.
 */
export function spaceUserIdOf(roomUrl: string, userId: number): string {
    return `${createHmac("sha256", SECRET_KEY).update(`space-user ${roomUrl}`).digest("hex").slice(0, 32)}_${userId}`;
}
