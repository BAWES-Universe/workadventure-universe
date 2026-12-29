/**
 * The room card a Brick shows (`universe_show_room`): which of the rooms Orbit answered with is shown, and how its picture is copied into
 * Universe without the words ever waiting for it.
 */
import { describe, expect, it, vi } from 'vitest';
import { AdminApiService } from '../../server/AdminApiService';
import { chooseRoom, showRoomDefinition } from '../../ai/RoomCards';
import { RETRY_AFTER_MS, ROOM_PICTURE_SIDE_PX, RoomPictures } from '../../services/RoomPictures';
import type { PlaceView } from '../../server/AdminApiService';

const place = (room: string, world = 'HQ'): PlaceView => ({
    roomUrl: `https://play.example.test/@/bawes/${world.toLowerCase()}/${room.toLowerCase()}`,
    room,
    world,
    universe: 'BAWES',
});

describe('choosing the room to show', () => {
    it('shows the only room found, and tells the Brick its names and no address', () => {
        const chosen = chooseRoom([place('Lounge')], 'somewhere to meet');
        expect(chosen.show?.room).toBe('Lounge');
        expect(JSON.stringify(chosen.result)).not.toContain('https://');
    });

    it('shows the one room named exactly, among several', () => {
        expect(chooseRoom([place('Lounge'), place('Lounge annex')], ' lounge ').show?.room).toBe('Lounge');
    });

    it('asks again when several could be meant', () => {
        const chosen = chooseRoom([place('Lounge'), place('Lounge', 'Garden')], 'lounge');
        expect(chosen.show).toBeUndefined();
        expect(chosen.result).toMatchObject({ success: false, rooms: [{ world: 'HQ' }, { world: 'Garden' }] });
    });

    it('says when nothing matches', () => {
        expect(chooseRoom([], 'attic').result).toMatchObject({ success: false });
    });
});

describe('which room comes first', () => {
    const mine = (room: string): PlaceView => ({ ...place(room), yours: true });
    const team = (room: string): PlaceView => ({ ...place(room), member: true });

    it("shows the person's own room when no words were asked, the first Orbit gives", () => {
        const chosen = chooseRoom([team('Office'), mine('Den'), mine('Attic'), place('Hall')], '');
        expect(chosen.show?.room).toBe('Den');
        expect(chosen.result).toMatchObject({ shown: { room: 'Den', theirOwn: true } });
    });

    it("shows their team's room when they have none of their own", () => {
        expect(chooseRoom([place('Hall'), team('Office')], '').show?.room).toBe('Office');
    });

    it("shows nobody else's room without words to say which, even when it is the only one", () => {
        const chosen = chooseRoom([place('Hall')], '  ');
        expect(chosen.show).toBeUndefined();
        expect(chosen.result).toMatchObject({ success: false, rooms: [{ room: 'Hall' }] });
        expect(String(chosen.result.error)).toContain('None of these is their own');
    });

    it("tells the Brick the rule: their own first, somebody else's only for a reason it can say, and no title to write", () => {
        const { description, parameters } = showRoomDefinition().function;
        expect(description).toContain('Their own room');
        expect(description).toContain("Somebody else's room only for a reason");
        expect(Object.keys(parameters.properties as object)).toEqual(['query', 'later']);
    });
});

describe('copying a room picture', () => {
    const fetched = { body: Buffer.from('picture'), contentType: 'image/png', finalUrl: 'https://cdn.example.test/a.png' };
    const small = { data: Buffer.from('small'), mime: 'image/jpeg' as const, width: 600, height: 300 };

    function make() {
        const fetcher = { fetch: vi.fn(async () => fetched) };
        const thumbnail = vi.fn(async () => small);
        const upload = vi.fn(async () => 'mxc://chat.example.test/abc');
        const pictures = new RoomPictures(fetcher as never, thumbnail);
        pictures.useUploader(upload);
        return { fetcher, thumbnail, upload, pictures };
    }

    it('copies once, redrawn small, and answers it from then on', async () => {
        const { fetcher, thumbnail, upload, pictures } = make();
        const url = 'https://cdn.example.test/a.png';
        expect(pictures.ready(url)).toBeUndefined();
        await Promise.all([pictures.warm('b1', url), pictures.warm('b1', url)]);
        await pictures.warm('b1', url);
        expect(pictures.ready(url)).toBe('mxc://chat.example.test/abc');
        expect(fetcher.fetch).toHaveBeenCalledTimes(1);
        expect(thumbnail.mock.calls[0]).toEqual([fetched.body, 'image/png', expect.any(Number), undefined, ROOM_PICTURE_SIDE_PX]);
        expect(upload).toHaveBeenCalledWith('b1', small.data, 'image/jpeg');
    });

    it('keeps the plain tile when the picture cannot be copied, and tries again only later', async () => {
        const { fetcher, pictures } = make();
        fetcher.fetch.mockRejectedValue(new Error('refused'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.useFakeTimers();
        try {
            await pictures.warm('b1', 'https://cdn.example.test/a.png');
            await pictures.warm('b1', 'https://cdn.example.test/a.png');
            expect(fetcher.fetch).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(RETRY_AFTER_MS + 1);
            await pictures.warm('b1', 'https://cdn.example.test/a.png');
            expect(fetcher.fetch).toHaveBeenCalledTimes(2);
            expect(pictures.ready('https://cdn.example.test/a.png')).toBeUndefined();
            expect(warn.mock.calls.join()).not.toContain('cdn.example.test');
        } finally {
            vi.useRealTimers();
            warn.mockRestore();
        }
    });
});

describe('asking Orbit for rooms', () => {
    it('says a person is signed in only when they are, so a guest or an id alone gets public rooms', async () => {
        const call = vi.fn(async (..._args: unknown[]) => ({ data: { places: [] } }));
        const ask = (signedIn: boolean) => AdminApiService.prototype.findPlaces.call({ brickCall: call } as unknown as AdminApiService, 'b1', 'u1', { query: 'lounge', signedIn });
        await ask(true);
        await ask(false);
        expect(call.mock.calls[0][3]).toEqual({ userId: 'u1', signedIn: 'true', q: 'lounge' });
        expect(call.mock.calls[1][3]).toEqual({ userId: 'u1', q: 'lounge' });
    });
});
