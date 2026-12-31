import { quietLinks } from "@workadventure/shared-utils/src/ChatLinks/findLinks";
import type { ChatMessage, ChatMessageContent } from "../Connection/ChatConnection";
import { artifactLink } from "../../Artifacts/ArtifactApi";
import { artifactIdOfLink } from "../../Artifacts/artifactLinkCard";
import { getForwardableWords, getSaveableFiles, isImageUrl } from "../Components/Room/MessageActions/messageActions";
import { MAX_FORWARD_CHATS, MAX_FORWARD_FILES, PartialForwardError, type ForwardMaterial } from "./forwardWire";

export * from "./forwardWire";

/**
 * Forward (game, 8 Dec): what a message forwards, and sending it to several chats. Nothing in here reads a store or talks to a
 * server, so every rule can be unit tested. The event itself (its field and its plain form) is in `forwardWire`, which the chat
 * connection reads without loading anything of the game.
 */

/** The words of a message that are its own: a forwarded message's words, else its text or its caption. */
export function ownWordsOf(type: ChatMessage["type"], content: ChatMessageContent): string {
    if (content.forwarded) return content.forwarded.words;
    return getForwardableWords(type, content) ?? "";
}

/**
 * What a message forwards, or undefined when there is nothing to forward from it yet (a picture that has not loaded, a message
 * with no words). Whether the message may be forwarded at all is `message.forwardable`, which the chat sets.
 */
export function forwardMaterialOf(message: ChatMessage, content: ChatMessageContent): ForwardMaterial | undefined {
    if (message.artifact) {
        const link = artifactLink(message.artifact.id);
        if (!link) return undefined;
        const { id, version, title } = message.artifact;
        return { kind: "document", words: link, files: [], document: { id, version, title, link } };
    }
    const words = ownWordsOf(message.type, content);
    // Words that are only the link to a document (one forwarded on, or pasted) are a document too: the same check of who can open it
    if (
        (message.type === "text" || message.type === "proximity") &&
        getSaveableFiles(message.type, content).length === 0
    ) {
        const link = words.trim();
        const id = /\s/.test(link) ? undefined : artifactIdOfLink(link);
        if (id) return { kind: "document", words: link, files: [], document: { id, version: 0, title: link, link } };
    }
    // One of its files waits for a tap to load: nothing is forwarded until all of them are here, so none is left out unsaid
    if (content.deferredFiles?.length) return undefined;
    const files = getSaveableFiles(message.type, content);
    if (files.length > MAX_FORWARD_FILES) return undefined;
    const emojis = emojisOf(content);
    if (message.type === "text" || message.type === "proximity") {
        if (words === "") return undefined;
        // A reply that carried cards goes on as plain words, where nothing marks a card's: none of its links is previewed
        return {
            kind: "text",
            words: message.wordsOutsideCards === undefined ? words : quietLinks(words),
            files: [],
            ...emojis,
        };
    }
    if (files.length === 0) return undefined;
    if (message.type === "audio" && content.isVoice === true) {
        return {
            kind: "voice",
            words,
            files,
            voice: { duration: content.voiceDuration ?? 0, waveform: content.voiceWaveform },
            ...emojis,
        };
    }
    if (message.type === "video") return { kind: "video", words, files, ...emojis };
    if (message.type === "audio") return { kind: "audio", words, files, ...emojis };
    const allPhotos = files.every((file) => isImageUrl(file.url));
    return { kind: message.type === "image" || allPhotos ? "photos" : "files", words, files, ...emojis };
}

/** What the names in a message's words mean: as it said, so that another universe does not draw its own of them. */
function emojisOf(content: ChatMessageContent): Pick<ForwardMaterial, "emojis" | "emojisFromHere"> {
    if (content.forwarded) {
        const said = Object.entries(content.forwarded.wordsEmojis ?? {}).map(
            ([name, { id, universeId, mxc }]) => [name, { id, universeId, ...(mxc ? { mxc } : {}) }] as const
        );
        return said.length > 0 ? { emojis: Object.fromEntries(said) } : {};
    }
    if (content.universeEmoji) return { emojisFromHere: true };
    // The message's own copy of each picture goes along
    const carried = Object.entries(content.emoticons ?? {}).flatMap(([name, { id, universeId, mxc }]) =>
        id && universeId ? [[name, { id, universeId, ...(mxc ? { mxc } : {}) }] as const] : []
    );
    return carried.length > 0 ? { emojis: Object.fromEntries(carried) } : {};
}

/** The chats that took the forward, and the ones that did not (`partial`: the ones among those that have some of it). */
export interface ForwardOutcome {
    sent: string[];
    failed: string[];
    partial: string[];
}

/**
 * Sends to each chat, one at a time and in the order given, and says which took it and which did not. A chat that fails does not
 * hold back the next. Never more than five: the rest are left alone and counted as not sent.
 */
export async function forwardEach(
    targetIds: readonly string[],
    send: (targetId: string) => Promise<void>
): Promise<ForwardOutcome> {
    const outcome: ForwardOutcome = { sent: [], failed: [], partial: [] };
    const ids = Array.from(new Set(targetIds));
    /* eslint-disable no-await-in-loop -- one chat after the other, so each lands in the order picked */
    for (const [index, id] of ids.entries()) {
        if (index >= MAX_FORWARD_CHATS) {
            outcome.failed.push(id);
            continue;
        }
        try {
            await send(id);
            outcome.sent.push(id);
        } catch (error) {
            console.warn("Could not forward to a chat", error);
            outcome.failed.push(id);
            if (error instanceof PartialForwardError) outcome.partial.push(id);
        }
    }
    /* eslint-enable no-await-in-loop */
    return outcome;
}

/** A chat that can take a forward, and say when it did not. Only a chat on the chat server can. */
export interface ForwardingTarget {
    sendForwardOrThrow?: (material: ForwardMaterial, note: string) => Promise<void>;
    /** Whether the person may post in this chat now (a chat that only some may write in says no): such a chat is not offered. */
    canForwardInto?: () => boolean;
}

/** Whether a chat is offered in the list: it can take a forward, and the person may post in it. */
export function canForwardInto(room: unknown): boolean {
    const target = room as ForwardingTarget;
    return typeof target.sendForwardOrThrow === "function" && target.canForwardInto?.() !== false;
}
