import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import type { MeetMedia } from "./MeetCalls";

/**
 * How long a pass can be used to connect. It is made the moment the browser asks, and a connected browser is given
 * fresh ones by the media server itself.
 */
const PASS_TTL = "2m";

/** The media server for calls joined from a link: the same LiveKit server the back uses for meetings. */
export function livekitMeetMedia(host: string, apiKey: string, apiSecret: string): MeetMedia {
    const rooms = new RoomServiceClient(host, apiKey, apiSecret);
    const url = host.replace(/^http/, "ws");
    return {
        async createRoom(room, maxParticipants) {
            await rooms.createRoom({ name: room, maxParticipants });
        },
        async deleteRoom(room) {
            try {
                await rooms.deleteRoom(room);
            } catch (error) {
                // Already closed by itself (the media server closes an empty room)
                if (!isNotFound(error)) throw error;
            }
        },
        async listIdentities(room) {
            try {
                return (await rooms.listParticipants(room)).map((participant) => participant.identity);
            } catch (error) {
                if (isNotFound(error)) return [];
                throw error;
            }
        },
        async removeParticipant(room, identity) {
            try {
                await rooms.removeParticipant(room, identity);
            } catch (error) {
                if (!isNotFound(error)) throw error;
            }
        },
        async listRooms(names) {
            return (await rooms.listRooms(names)).map((room) => room.name);
        },
        async pass(room, { identity, name, info }) {
            const token = new AccessToken(apiKey, apiSecret, {
                identity,
                name,
                metadata: JSON.stringify(info),
                ttl: PASS_TTL,
            });
            token.addGrant({
                room,
                roomJoin: true,
                canSubscribe: true,
                canPublish: true,
                canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
                // Reactions. Every browser ignores anything that is not one (see isMeetReaction).
                canPublishData: true,
                // The name and the role in the pass are the server's word: nobody renames themselves in a call
                canUpdateOwnMetadata: false,
            });
            return { url, token: await token.toJwt() };
        },
    };
}

function isNotFound(error: unknown): boolean {
    const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
    return code === "not_found" || status === 404;
}
