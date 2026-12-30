import { createCanvas } from '@napi-rs/canvas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { imageRequest, publishPostImage } from '../server/TeamPostImage';
import { uploadAttachmentWithLink } from '../matrix/uploadAttachment';
import { headerSize, sniffType } from '../services/ImageThumbnail';
import type { TeamState } from '../matrix/TeamRooms';
import type { TeamPosts } from '../ai/TeamPostTools';

vi.mock('../matrix/uploadAttachment', () => ({ uploadAttachmentWithLink: vi.fn() }));
const upload = vi.mocked(uploadAttachmentWithLink);
afterEach(() => vi.resetAllMocks());

const job = { postId: 'post', userUuid: 'person', revision: 7, imageEventId: '$photo' };
const state: TeamState = {
    roomId: '!team',
    blocked: false,
    joined: ['@omar'],
    roster: { botId: 'brick', roomId: '!team', name: 'Social Brick', shared: true, people: [
        { uuid: 'person', chatId: '@omar', name: 'Omar', part: 'uses', holder: false },
    ] },
};
const post = { id: 'post', imageEventId: '$photo', revision: 7, status: 'sending', approvedAt: '2026-12-28T12:00:00.000Z' };
const view: TeamPosts = { botId: 'brick', part: 'uses', posts: [post], runners: ['Sara'] };
const photo = { room_id: '!team', event_id: '$photo', type: 'm.room.message', sender: '@omar', content: { msgtype: 'm.image', url: 'mxc://matrix.test/1' } };
const source = () => ({
    rooms: { look: vi.fn(async () => state) },
    orbit: { teamPosts: vi.fn(async () => view) },
    botUserId: '@brick',
    client: {
        findEvent: vi.fn(async () => photo),
        downloadMedia: vi.fn(async () => ({ data: createCanvas(720, 540).toBuffer('image/png'), contentType: 'image/png' })),
    },
});

describe('a team post photo at delivery', () => {
    it('publishes only the claimed revision, keeping its proportions without a thumbnail crop', async () => {
        const port = source();
        upload.mockResolvedValue({ location: 'https://photos.test/id' });
        expect(await publishPostImage('brick', job, port)).toBe('https://photos.test/id');
        expect(port.orbit.teamPosts).toHaveBeenCalledWith('brick', 'person', '!team');
        expect(port.client.findEvent).toHaveBeenCalledWith('@brick', '!team', '$photo');
        expect(port.client.downloadMedia).toHaveBeenCalledWith('@brick', 'mxc://matrix.test/1');
        expect(upload).toHaveBeenCalledTimes(1);
        const [bytes, type, name] = upload.mock.calls[0];
        expect(sniffType(bytes)).toBe('jpeg');
        expect(headerSize(bytes, 'jpeg')).toEqual({ width: 720, height: 540 });
        expect([type, name]).toEqual(['image/jpeg', 'team-post.jpg']);
    });

    it.each([{ status: 'pending' }, { status: 'stopped' }, { revision: 8 }, { imageEventId: '$wrong' }, { approvedAt: '' }])('refuses a mismatched post %j', async (change) => {
        const port = source();
        port.orbit.teamPosts.mockResolvedValue({ ...view, posts: [{ ...post, ...change }] });
        expect(await publishPostImage('brick', job, port)).toBeNull();
        expect(port.client.downloadMedia).not.toHaveBeenCalled();
        expect(upload).not.toHaveBeenCalled();
    });

    it('checks the team again after downloading and refuses a room change or redaction', async () => {
        const port = source();
        port.rooms.look.mockResolvedValueOnce(state).mockResolvedValueOnce({ ...state, blocked: true });
        expect(await publishPostImage('brick', job, port)).toBeNull();
        port.client.findEvent.mockResolvedValue({ ...photo, room_id: '!private' });
        expect(await publishPostImage('brick', job, port)).toBeNull();
        port.client.findEvent.mockResolvedValue({ ...photo, unsigned: { redacted_because: {} } } as typeof photo);
        expect(await publishPostImage('brick', job, port)).toBeNull();
        expect(await publishPostImage('brick', { ...job, userUuid: 'removed' }, port)).toBeNull();
        expect(port.client.downloadMedia).toHaveBeenCalledTimes(1);
        expect(upload).not.toHaveBeenCalled();
    });

    it('takes no room, media address, or sign-in information from the request', () => {
        expect(imageRequest({ ...job, url: 'https://unrelated.test', roomId: '!wrong', token: 'x' })).toEqual(job);
        expect(imageRequest({ ...job, imageEventId: 'https://elsewhere.test' })).toBeNull();
        expect(imageRequest({ ...job, revision: '7' })).toBeNull();
    });
});
