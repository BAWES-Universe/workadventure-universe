import { makePostImage } from '../services/ImageThumbnail';
import type { MatrixAppServiceClient } from '../matrix/MatrixAppServiceClient';
import type { TeamRooms } from '../matrix/TeamRooms';
import type { AdminApiService } from './AdminApiService';
import { uploadAttachmentWithLink } from '../matrix/uploadAttachment';

export interface ImageRequest {
    userUuid: string;
    postId: string;
    revision: number;
    imageEventId: string;
}

export function imageRequest(body: unknown): ImageRequest | null {
    const raw = body as Partial<ImageRequest>;
    if (!raw || typeof raw.userUuid !== 'string' || !raw.userUuid || raw.userUuid.length > 256 ||
        typeof raw.postId !== 'string' || !raw.postId || raw.postId.length > 256 ||
        typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 1 ||
        typeof raw.imageEventId !== 'string' || !/^\$[^\s\u0000]{1,254}$/.test(raw.imageEventId)) return null;
    return { userUuid: raw.userUuid, postId: raw.postId, revision: raw.revision, imageEventId: raw.imageEventId };
}

interface Source {
    orbit: Pick<AdminApiService, 'teamPosts'>;
    rooms: Pick<TeamRooms, 'look'>;
    client: Pick<MatrixAppServiceClient, 'findEvent' | 'downloadMedia'>;
    botUserId: string;
}

/** Called at delivery only. Nothing in a chat or a model's arguments selects a download URL. */
export async function publishPostImage(botId: string, job: ImageRequest, source: Source): Promise<string | null> {
    const { orbit, rooms, client, botUserId } = source;
    const current = async () => {
        const state = await rooms.look(botId);
        if (!state || state.blocked || !state.roster.shared || state.roster.botId !== botId ||
            !state.roster.people.some((person) => person.uuid === job.userUuid)) return null;
        const view = await orbit.teamPosts(botId, job.userUuid, state.roomId);
        const post = view?.posts?.find((row) => row.id === job.postId);
        if (view?.botId !== botId || post?.status !== 'sending' || !post.approvedAt ||
            post.revision !== job.revision || post.imageEventId !== job.imageEventId) return null;
        const event = await client.findEvent(botUserId, state.roomId, job.imageEventId);
        if (!event || event.room_id !== state.roomId || event.event_id !== job.imageEventId ||
            event.type !== 'm.room.message' || event.unsigned?.redacted_because || event.content?.msgtype !== 'm.image') return null;
        const link = event.content.url;
        return typeof link === 'string' && link.startsWith('mxc://') ? { roomId: state.roomId, link } : null;
    };
    const picture = await current();
    if (!picture) return null;
    const file = await client.downloadMedia(botUserId, picture.link);
    if (file.data.length > 25 * 1024 * 1024) return null;
    const jpeg = await makePostImage(file.data, file.contentType.split(';')[0].trim());
    // Check again after the async download and decode. A changed post, room or redacted photo cancels this delivery.
    const still = await current();
    if (still?.roomId !== picture.roomId || still.link !== picture.link) return null;
    const uploaded = await uploadAttachmentWithLink(jpeg.data, jpeg.mime, 'team-post.jpg');
    for (const url of [uploaded?.location, uploaded?.lasting]) {
        if (!url || !URL.canParse(url)) continue;
        const target = new URL(url);
        if (target.protocol === 'https:' && !target.username && !target.password) return target.href;
    }
    return null;
}
