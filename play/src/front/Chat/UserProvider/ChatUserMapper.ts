import { get } from "svelte/store";
import type { AdminUser } from "../Connection/ChatConnection";
import type { SpaceUserExtended } from "../../Space/SpaceInterface";
import { resolveRoles, worldRolesStore } from "../Roles/WorldRoles";

export function mapExtendedSpaceUserToChatUser(user: SpaceUserExtended): AdminUser {
    return {
        uuid: user.uuid,
        chatId: user.chatID,
        pictureStore: user.pictureStore,
        availabilityStatus: user.reactiveUser.availabilityStatus,
        onACall: user.reactiveUser.onACall,
        roomName: user.roomName,
        playUri: user.playUri,
        username: user.name,
        gameName: user.name || undefined,
        isAdmin: user.tags.includes("admin"),
        isMember: user.tags.includes("member"),
        sharesUniverse: user.sharesUniverse,
        isGuest: !user.isLogged,
        roles: resolveRoles(user.tags, get(worldRolesStore)),
        isBot: isBotUser(user),
        visitCardUrl: user.visitCardUrl,
        color: user.color,
        spaceUserId: user.spaceUserId,
    };
}

/**
 * Bots (AI characters) join with the "bot" tag, and their ids start with "bot-". Either is enough, as on the server
 * (WebRTCCommunicationStrategy).
 */
export function isBotUser(user: { tags?: string[]; uuid?: string }): boolean {
    return (user.tags?.includes("bot") ?? false) || (user.uuid?.startsWith("bot-") ?? false);
}
