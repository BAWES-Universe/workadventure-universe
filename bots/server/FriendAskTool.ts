/**
 * Native, proposal-only DM tool. Invoke before the ordinary model sees the turn.
 * A goal, a model-selected function call, memory, a file and another Brick have
 * no entry point. Orbit never sends a proposal until its owner taps Ask.
 */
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

function proposedQuestion(text: string): { friendName: string; question: string } | null {
    // The dinner request in the first picture. Nothing else in the conversation is read.
    const dinner = /^(?:(?:please|can you|could you) )?find (?:me )?an evening for dinner with (.+?) this week[.!?]?$/i.exec(text);
    if (dinner) return { friendName: dinner[1].trim(), question: `When is ${dinner[1].trim()} free for dinner this week?` };
    const arabic = /^(?:جد|ابحث|دور) لي (?:عن )?(?:مساءً?|وقتاً?|وقت) (?:مناسباً? )?للعشاء مع (.+?) هذا الأسبوع[.!؟]?$/.exec(text);
    if (arabic) return { friendName: arabic[1].trim(), question: `متى تكون ${arabic[1].trim()} متفرغة للعشاء هذا الأسبوع؟` };
    // A colon or comma disambiguates multi-word names. Spoken requests may omit it.
    const ask =
        /^(?:please |can you |could you )?(?:ask|اسأل|اسألي|سل) (.+?)[,:،]\s*(.+)$/i.exec(text) ??
        /^(?:please |can you |could you )?(?:ask|اسأل|اسألي|سل) (\S+(?:['’]s Brick)?) ((?:when|if|whether|can|what|where|will|how|is|are|do|does|متى|هل|أين|كيف|ما) .+)$/i.exec(
            text
        );
    if (!ask) return null;
    const friendName = ask[1].replace(/['’]s Brick$/i, '').trim();
    const question = ask[2].trim();
    if (!friendName || !question || /^(?:me|my|yourself|us|them|him|her|myself)$/i.test(friendName)) return null;
    if (/^(?:if|whether) (?:she|he|they) (?:is|are) free(?: for dinner)?(?: this week)?[.!?]?$/i.test(question)) {
        return { friendName, question: question.replace(/^(?:if|whether) (?:she|he|they) (?:is|are) free/i, 'When are you free').replace(/[.!?]?$/, '?') };
    }
    return { friendName, question };
}

export type ReadEvent = (botId: string, roomId: string, eventId: string) => Promise<OriginalEvent | null>;

/** Reread the homeserver event. A DmReplyService call alone isn't proof of an authored message:
 * some calls are synthetic, some batch several texts, and a failed file can leave just a caption. */
export async function proposalFor(turn: DirectTurn, read: ReadEvent): Promise<Proposal | null> {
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
    const proposal = proposedQuestion(words);
    if (!proposal) return null;
    if (eventId.startsWith('$pick-') || eventId.startsWith('$app-')) return null;
    const event = await read(botId, roomId, eventId);
    if (!event) throw new Error('Could not verify the original message.');
    if (event.type !== 'm.room.message' || event.event_id !== eventId || event.sender !== person.matrixUserId || event.room_id !== roomId) return null;
    const data = event.content;
    if (!data || data['m.relates_to'] || Object.keys(data).some((key) => key.startsWith('universe.') || key.startsWith('net.bawes.'))) return null;
    if (voice) {
        if (data.msgtype !== 'm.audio' || !(data['m.voice'] || data['org.matrix.msc3245.voice']) || (data.filename && data.body && data.filename !== data.body))
            return null;
    } else if (data.msgtype !== 'm.text' || typeof data.body !== 'string' || data.body.trim() !== words) return null;
    return { action: 'offer', botId, ownerUuid, matrixUserId: person.matrixUserId, roomId, eventId, ...proposal };
}
