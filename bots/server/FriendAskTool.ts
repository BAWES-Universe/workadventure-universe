/**
 * The "ask a friend's Brick" tool. It is offered only in a turn its own person started by typing or saying
 * something in their own chat with the Brick, reread from the homeserver. A call only makes the offer card:
 * nothing reaches a friend until the person taps Ask. A goal, a schedule, a file, an App result, a
 * forwarded message or another Brick has no way in, as the tool is not in those turns.
 */
export const ASK_FRIEND_TOOL = 'ask_friends_brick';

/** The reason limit of Orbit's friend requests, which holds a friend's question too (`lib/friends.ts`). */
const QUESTION_MAX = 300;

export const ASK_FRIEND_DEFINITION = {
    type: 'function',
    function: {
        name: ASK_FRIEND_TOOL,
        description:
            "Ask a friend's Brick one question for your person. Call it only when this message asks you to ask or check something with a friend of theirs, such as finding an evening for dinner with them. It only shows your person a card with the exact question; nothing is sent until they tap Ask. Never call it to answer a question yourself.",
        parameters: {
            type: 'object',
            properties: {
                friend_name: { type: 'string', description: "The friend's name, as your person wrote it." },
                question: {
                    type: 'string',
                    maxLength: QUESTION_MAX,
                    description:
                        "One question addressed to that friend, in your person's language, keeping the days and times they meant. For example: When are you free for dinner this week?",
                },
            },
            required: ['friend_name', 'question'],
            additionalProperties: false,
        },
    },
};

type Person = { uuid: string; matrixUserId: string; isGuest: boolean };
type Source = {
    eventId?: string;
    roomId?: string;
    note?: boolean;
    namesFile?: boolean;
    starter?: string;
    connectedApp?: unknown;
    makeOffered?: unknown;
    newJobAsked?: unknown;
    pointedArtifactIds?: string[];
};

export type DirectTurn = {
    botId: string;
    ownerUuid: string;
    person: Person;
    text: string;
    attachments: { mediaType?: string }[];
    hooks: Source;
};

export type OriginalEvent = {
    type: string;
    event_id: string;
    room_id: string;
    sender: string;
    content: Record<string, unknown>;
};

/** A turn that may offer to ask: who, where and which message. The model's call is kept here. */
export type FriendTurn = {
    botId: string;
    ownerUuid: string;
    matrixUserId: string;
    roomId: string;
    eventId: string;
    asked?: { friendName: string; question: string };
};

export type Proposal = {
    action: 'offer';
    botId: string;
    ownerUuid: string;
    matrixUserId: string;
    roomId: string;
    eventId: string;
    friendName: string;
    question: string;
};

export type ReadEvent = (botId: string, roomId: string, eventId: string) => Promise<OriginalEvent | null>;

/** Reread the homeserver event. A DmReplyService call alone isn't proof of an authored message:
 * some calls are synthetic, some batch several texts, and a failed file can leave just a caption. */
export async function friendTurn(turn: DirectTurn, read: ReadEvent): Promise<FriendTurn | null> {
    const { botId, ownerUuid, person, hooks, attachments, text } = turn;
    const { eventId, roomId } = hooks;
    if (
        !ownerUuid ||
        ownerUuid !== person.uuid ||
        person.isGuest ||
        !person.matrixUserId ||
        !eventId ||
        !roomId ||
        hooks.note ||
        hooks.namesFile ||
        hooks.starter ||
        hooks.connectedApp ||
        hooks.makeOffered ||
        hooks.newJobAsked ||
        hooks.pointedArtifactIds?.length
    )
        return null;
    const voice = attachments.length === 1 && attachments[0].mediaType === 'audio' && text.startsWith('[Voice note] ');
    if (attachments.length && !voice) return null;
    const words = voice ? text.slice('[Voice note] '.length).trim() : text.trim();
    if (!words || eventId.startsWith('$pick-') || eventId.startsWith('$app-')) return null;
    const event = await read(botId, roomId, eventId);
    if (!event) return null;
    if (event.type !== 'm.room.message' || event.event_id !== eventId || event.sender !== person.matrixUserId || event.room_id !== roomId) return null;
    const data = event.content;
    if (!data || data['m.relates_to'] || Object.keys(data).some((key) => key.startsWith('universe.') || key.startsWith('net.bawes.'))) return null;
    if (voice) {
        if (data.msgtype !== 'm.audio' || !(data['m.voice'] || data['org.matrix.msc3245.voice']) || (data.filename && data.body && data.filename !== data.body))
            return null;
    } else if (data.msgtype !== 'm.text' || typeof data.body !== 'string' || data.body.trim() !== words) return null;
    return { botId, ownerUuid, matrixUserId: person.matrixUserId, roomId, eventId };
}

// The marks Orbit strips from a question (`cleanReason`), and refuses one that still has them: line breaks,
// direction and zero-width marks, tag characters and half an emoji. A real flag is kept.
const UNSEEN =
    /(\u{1f3f4}[\u{e0030}-\u{e0039}\u{e0061}-\u{e007a}]{2,6}\u{e007f})|[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ud800-\udfff\u{e0000}-\u{e007f}]/gu;
const oneLine = (words: string) =>
    words
        .replace(/\s+/g, ' ')
        .replace(UNSEEN, (_mark, flag: string | undefined) => flag ?? '')
        .replace(/\s+/g, ' ')
        .trim();

/** Takes this tool's call out of a reply's calls, so no other round or handler ever sees it. */
export function takeFriendAsk(
    calls: Map<string, { name: string; arguments: string }>,
    broken: boolean
): { friendName: string; question: string } | undefined {
    let asked: { friendName: string; question: string } | undefined;
    for (const [id, call] of calls) {
        if (call.name !== ASK_FRIEND_TOOL) continue;
        calls.delete(id);
        if (asked || broken) continue;
        try {
            const args = JSON.parse(call.arguments) as { friend_name?: unknown; question?: unknown };
            const friendName = typeof args.friend_name === 'string' ? oneLine(args.friend_name).replace(/['’]s Brick$/i, '').trim() : '';
            const question = typeof args.question === 'string' ? oneLine(args.question) : '';
            if (friendName && question && [...question].length <= QUESTION_MAX) asked = { friendName, question };
        } catch {
            // Half-written arguments ask nothing.
        }
    }
    return asked;
}

export function proposalOf(turn: FriendTurn): Proposal | null {
    const { asked, ...where } = turn;
    return asked ? { action: 'offer', ...where, ...asked } : null;
}
