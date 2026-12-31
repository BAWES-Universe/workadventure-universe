import { EventProcessor } from "./EventProcessor";

export const eventProcessor = new EventProcessor();

/**
 * The most people one message can mention, the same cap Discord's API documents for the users a message can mention ("Array of user ids
 * to mention, max 100", Allowed Mentions Object). A crafted message can't fan out wider, and only people in the space count anyway.
 */
export const MAX_MENTIONS = 100;

/** The people a message mentions, as the sender picked them: only people in the space, each once. Anything else is dropped. */
export function mentionsInSpace(mentions: string[] | undefined, users: { spaceUserId: string }[]): string[] {
    if (!mentions || mentions.length === 0) return [];
    const present = new Set(users.map((user) => user.spaceUserId));
    const kept = new Set<string>();
    for (const id of mentions) {
        if (present.has(id)) kept.add(id);
        if (kept.size >= MAX_MENTIONS) break;
    }
    return [...kept];
}

eventProcessor.registerPublicEventProcessor("spaceMessage", (event, senderId, users) => {
    if (event.$case !== "spaceMessage") {
        // FIXME: improve the typing of the method to avoid this
        throw new Error("Invalid event type");
    }

    const sender = users.find((user) => user.spaceUserId === senderId);

    if (!sender) {
        throw new Error("Sender not found");
    }

    return {
        $case: "spaceMessage",
        spaceMessage: {
            message: event.spaceMessage.message,
            characterTextures: sender.characterTextures,
            name: sender.name,
            url: event.spaceMessage.url,
            mediaType: event.spaceMessage.mediaType,
            mimeType: event.spaceMessage.mimeType,
            galleryUrls: event.spaceMessage.galleryUrls,
            fileName: event.spaceMessage.fileName,
            fileNames: event.spaceMessage.fileNames,
            id: event.spaceMessage.id,
            replyTo: event.spaceMessage.replyTo,
            spoken: event.spaceMessage.spoken,
            voiceDurationMs: event.spaceMessage.voiceDurationMs,
            voiceWaveform: event.spaceMessage.voiceWaveform ?? [],
            // The one person a bot's message is for (#1993). Passed on as it is: the pusher delivers it to that person
            // alone, and only when a bot sent it
            onlyFor: event.spaceMessage.onlyFor,
            // Who the sender picked from the @ list: only people really in the space (see mentionsInSpace)
            mentions: mentionsInSpace(event.spaceMessage.mentions, users),
            // Which files the pusher saw the sender's receipts for. The receipts themselves are never passed on
            uploadReceipts: [],
            provenFileIds: event.spaceMessage.provenFileIds ?? [],
        },
    };
});

eventProcessor.registerPublicEventProcessor("spaceMessageReaction", (event, senderId, users) => {
    if (event.$case !== "spaceMessageReaction") {
        // FIXME: improve the typing of the method to avoid this
        throw new Error("Invalid event type");
    }

    const sender = users.find((user) => user.spaceUserId === senderId);

    if (!sender) {
        throw new Error("Sender not found");
    }

    return {
        $case: "spaceMessageReaction",
        spaceMessageReaction: {
            messageId: event.spaceMessageReaction.messageId,
            reaction: event.spaceMessageReaction.reaction,
            add: event.spaceMessageReaction.add,
            name: sender.name,
        },
    };
});

eventProcessor.registerPublicEventProcessor("spaceMessageTranscript", (event, senderId, users) => {
    if (event.$case !== "spaceMessageTranscript") {
        // FIXME: improve the typing of the method to avoid this
        throw new Error("Invalid event type");
    }

    if (!users.some((user) => user.spaceUserId === senderId)) {
        throw new Error("Sender not found");
    }

    // Passed on as it is: receivers accept it only from a bot, and only under the note with that id from that sender.
    return {
        $case: "spaceMessageTranscript",
        spaceMessageTranscript: {
            messageId: event.spaceMessageTranscript.messageId,
            state: event.spaceMessageTranscript.state,
            text: event.spaceMessageTranscript.text,
            senderUserId: event.spaceMessageTranscript.senderUserId,
        },
    };
});

eventProcessor.registerPublicEventProcessor("spaceIsTyping", (event, senderId, users) => {
    if (event.$case !== "spaceIsTyping") {
        // FIXME: improve the typing of the method to avoid this
        throw new Error("Invalid event type");
    }

    const sender = users.find((user) => user.spaceUserId === senderId);

    if (!sender) {
        throw new Error("Sender not found");
    }

    return {
        $case: "spaceIsTyping",
        spaceIsTyping: {
            isTyping: event.spaceIsTyping.isTyping,
            characterTextures: sender.characterTextures,
            name: sender.name,
        },
    };
});
