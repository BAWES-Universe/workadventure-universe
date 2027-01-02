import { get, writable } from "svelte/store";
import type { ChatMessage } from "../Chat/Connection/ChatConnection";
import { readArtifactLine, type ArtifactCard, type ArtifactKind } from "./artifactCard";

/** What the box above the message field says while the next message asks a bot to change an artifact. */
export interface ChangingArtifact {
    /** The card message the reply points at: the box only shows while that reply is the one picked. */
    messageId: string;
    title: string;
    version: number;
    maker: string;
    kind: ArtifactKind | undefined;
}

export const changingArtifactStore = writable<ChangingArtifact | undefined>(undefined);

/** The artifact card a bot's message carries, or undefined. */
export function cardOfMessage(message: ChatMessage): ArtifactCard | undefined {
    if (get(message.isDeleted)) return undefined;
    return message.artifact ?? readArtifactLine(get(message.content).body, message.sender?.isBot === true);
}
