/**
 * Whether a chat link is a room of this Universe, so that it is shown as the room. Only where there is an Orbit to ask
 * about rooms: without one, such a link stays an ordinary link.
 */
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { readRoomLink, type RoomLink } from "./RoomCard";

export function roomLinkOfChat(url: string): RoomLink | undefined {
    return botApiService.adminOrigin ? readRoomLink(url, window.location.origin) : undefined;
}
