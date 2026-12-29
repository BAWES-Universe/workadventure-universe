/**
 * `universe_show_room`: a room shown as a card under the Brick's reply, with its picture, who is there and a Visit button. Orbit only answers
 * with rooms the person asking may enter, so nothing about any other room reaches the Brick. Meeting is about the person, not the place:
 * their own room comes first, and somebody else's is shown only for a reason the Brick can say.
 */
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
            description: [
                'Show a room of Universe as a card under your reply, with its picture, how many people are there and a Visit button. Only rooms the person may enter are found.',
                'Which room, in this order:',
                '1. No room when they only want to talk: suggest they invite the other person over, or message them.',
                '2. Their own room when they need a place and name none: call this with an empty query.',
                '3. For a group, or a project with a name of its own, or when they have no room of their own: suggest they make a new room. If they say no, use their own.',
                "4. Somebody else's room only for a reason you say in your answer: they named it or asked to join someone who is there, its description shows something to do that fits what they asked, or they asked to look around.",
                'With no such reason, answer in words and do not call this.',
                'Never say a room is free, quiet or big enough, or what the people in it are doing.',
            ].join('\n'),
            parameters: {
                type: 'object',
                properties: {
                    query: {
                        type: 'string',
                        description: "Words from the room's name, and from its world's name if you know it, or words for something to do there. Leave it empty for the person's own room.",
                    },
                    later: {
                        type: 'boolean',
                        description: 'True when they will go there at a later time, so the card does not count who is there now.',
                    },
                },
            },
        },
    };
}

/**
 * What a lookup gives: the room to show, or what to tell the Brick. With no words asked, the person's own room is shown (Orbit puts the one
 * they use most first), else their team's. With words, a room is shown when it is the only one found, or the only one named exactly that.
 * Otherwise the Brick is told what there is and asks again.
 */
export function chooseRoom(places: PlaceView[], query: string): { show?: PlaceView; result: Record<string, unknown> } {
    const asked = query.trim().toLocaleLowerCase();
    const exact = places.filter((place) => place.room.toLocaleLowerCase() === asked);
    const show = !asked
        ? (places.find((place) => place.yours) ?? places.find((place) => place.member))
        : places.length === 1
          ? places[0]
          : exact.length === 1
            ? exact[0]
            : undefined;
    const told = ({ room, world, universe, description, yours, member }: PlaceView) => ({
        room,
        world,
        universe,
        ...(description ? { description } : {}),
        ...(yours ? { theirOwn: true } : {}),
        ...(member ? { theirTeams: true } : {}),
    });
    if (show) {
        return {
            show,
            result: {
                success: true,
                shown: told(show),
                note: 'The room card with its Visit button is under your reply. Answer in words, without an address.',
            },
        };
    }
    if (places.length === 0) return { result: { success: false, error: 'No room they may enter matches. Say so, or try other words.' } };
    return {
        result: {
            success: false,
            rooms: places.map(told),
            error: asked
                ? `Several rooms match. Call ${SHOW_ROOM_TOOL} again with the room and world name of the one you mean.`
                : `None of these is their own. Show one only for a reason you can say (they asked to look around, or it has something to do they asked for), by calling ${SHOW_ROOM_TOOL} with its room and world name. Otherwise answer in words and suggest they make a room.`,
        },
    };
}
