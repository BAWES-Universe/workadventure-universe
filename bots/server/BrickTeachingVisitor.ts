/** No title, file, chat text or user-selected attribution crosses this boundary.
 * Orbit checks the artifact, requester, maker, room and version again and deduplicates the receipt. */
export interface DeliveredHelp {
    botId: string;
    artifactId: string;
    version: number;
    chatId: string;
    roomId: string;
}

export function deliveredHelp(input: {
    botId: string;
    roomId: string;
    person: { uuid: string; matrixUserId: string; isGuest: boolean };
    card: { id: string; version: number };
    receipt: unknown;
    ownerUuid?: string;
    request: boolean;
}): DeliveredHelp | undefined {
    const { botId, person, roomId, card, ownerUuid, receipt } = input;
    if (!input.request || person.isGuest || ownerUuid === person.uuid || !person.matrixUserId || !roomId) return;
    if (typeof receipt !== 'string' || !receipt || !card.id || !Number.isSafeInteger(card.version) || card.version < 1) return;
    return { botId, artifactId: card.id, version: card.version, chatId: person.matrixUserId, roomId };
}
