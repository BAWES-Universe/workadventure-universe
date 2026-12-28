/**
 * `universe_show_room`: a room shown as a card under the Brick's reply, with its picture, who is there and a Visit button (the reply-card
 * mock's "Room to meet in"). Orbit only answers with rooms the person asking may enter, so nothing about any other room reaches the Brick.
 */
import { MAX_ROOM_HEADING_CHARS, plainWords } from '../../libs/shared-utils/src/ReplyCards';
import type { PlaceView } from '../server/AdminApiService';

export const SHOW_ROOM_TOOL = 'universe_show_room';

export function isShowRoomTool(name: string): boolean {
    return name === SHOW_ROOM_TOOL;
}

export function showRoomDefinition(): { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } } {
    return {
        type: 'function',
        function: {
            name: SHOW_ROOM_TOOL,
            description:
                'Show a room of Universe as a card under your reply, with its picture, how many people are there and a Visit button. Use it when the person asks where to meet or go, or asks about a room by name. Only rooms they may enter are found.',
            parameters: {
                type: 'object',
                properties: {
                    title: {
                        type: 'string',
                        description: `A few plain words shown above the card, in the person's language, saying what the room is for, for example "Room to meet in". At most ${MAX_ROOM_HEADING_CHARS} characters.`,
                    },
                    query: {
                        type: 'string',
                        description: "Words from the room's name, and from its world's name if you know it. Leave it empty to see which rooms there are.",
                    },
                },
                required: ['title'],
            },
        },
    };
}

/**
 * What a lookup gives: the room to show, or what to tell the Brick. One room is shown when it is the only one found, or the only one whose
 * name is exactly what was asked; with several, the Brick is told their names and asks again.
 */
export function chooseRoom(places: PlaceView[], query: string): { show?: PlaceView; result: Record<string, unknown> } {
    const asked = query.trim().toLocaleLowerCase();
    const exact = places.filter((place) => place.room.toLocaleLowerCase() === asked);
    const show = places.length === 1 ? places[0] : exact.length === 1 ? exact[0] : undefined;
    if (show) {
        return {
            show,
            result: {
                success: true,
                shown: { room: show.room, world: show.world, universe: show.universe },
                note: 'The room card with its Visit button is under your reply. Answer in words, without an address.',
            },
        };
    }
    if (places.length === 0) return { result: { success: false, error: 'No room they may enter matches. Say so, or try other words.' } };
    return {
        result: {
            success: false,
            rooms: places.map(({ room, world, universe, description }) => ({ room, world, universe, ...(description ? { description } : {}) })),
            error: `Several rooms match. Call ${SHOW_ROOM_TOOL} again with the room and world name of the one you mean.`,
        },
    };
}

/** The line above the card, when the model wrote one that is plain words. */
export function roomHeading(args: Record<string, unknown>): string | undefined {
    return plainWords(args.title, MAX_ROOM_HEADING_CHARS);
}
