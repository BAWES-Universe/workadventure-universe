import type { DoorBackAnswer, DoorBackQuery } from "@workadventure/messages";
import { GRPC_MAX_MESSAGE_SIZE } from "../enums/EnvironmentVariable";
import type { SocketData } from "../models/Websocket/SocketData";
import { adminService } from "./AdminService";
import { apiClientRepository } from "./ApiClientRepository";
import { memberTagsFor } from "./BotTokenTags";
import { jwtTokenManager } from "./JWTTokenManager";

const REFUSED: DoorBackAnswer = { allowed: false, present: false, removable: false };

/** The other room's full address, when it is another room of this server. */
export function otherRoomOfThisServer(target: string, currentRoom: string): string | undefined {
    try {
        const current = new URL(currentRoom);
        const url = new URL(target, current);
        if (url.origin !== current.origin || !/^\/[@~]\//.test(url.pathname)) return undefined;
        // One address for a room, however it was typed: its turn, its server and its open copy are found by it.
        const path = url.pathname.replace(/\/+$/, "");
        if (path === current.pathname.replace(/\/+$/, "")) return undefined;
        return url.origin + path;
    } catch {
        return undefined;
    }
}

/**
 * Asks the other room's side to look for, add or remove the door that leads back here. What the person may do there
 * is asked of the admin first, as when they join it, but without counting it as a visit.
 */
export async function askDoorBack(socketData: SocketData, query: DoorBackQuery): Promise<DoorBackAnswer> {
    const roomUrl = otherRoomOfThisServer(query.roomUrl, socketData.roomId);
    if (!roomUrl) return REFUSED;

    const tokenData = socketData.token ? jwtTokenManager.verifyJWTToken(socketData.token) : null;
    const userIdentifier = socketData.userIdentifier ?? "";
    const member = await adminService.fetchMemberDataByUuid(
        userIdentifier,
        tokenData?.accessToken,
        roomUrl,
        socketData.ipAddress,
        [],
        undefined,
        undefined,
        tokenData?.tags ?? [],
        undefined,
        undefined,
        undefined,
        false
    );
    if (member.status !== "ok" || !member.canEdit) return REFUSED;

    const back = await apiClientRepository.getClient(roomUrl, GRPC_MAX_MESSAGE_SIZE);
    return new Promise<DoorBackAnswer>((resolve, reject) => {
        back.handleDoorBack(
            {
                query: { ...query, roomUrl },
                fromPath: new URL(socketData.roomId).pathname,
                userTags: memberTagsFor(userIdentifier, socketData.isLogged, tokenData?.tags, member.tags),
                userCanEdit: true,
                userUUID: member.userUuid,
                userName: socketData.name,
            },
            (error, answer) => (error ? reject(error) : resolve(answer))
        );
    });
}
