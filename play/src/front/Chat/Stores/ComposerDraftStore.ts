/**
 * Drafts of the proximity chat's composer, kept in this tab's memory only, so two tabs of the same account
 * (clones), each in its own bubble, never overwrite each other's drafts. Saved rooms and DMs keep their
 * drafts in IndexedDB (DraftMessageService), as before.
 *
 * A draft is tied to the space it was written in: once that bubble or meeting is left, the draft is dropped
 * instead of showing up, ready to send, in the next group.
 */

export interface ComposerDraft {
    /** The composer's content (it may contain <br> tags for new lines). */
    message: string;
    replyingToMessageId: string | null;
    /** The proximity space generation the draft was written in; undefined for other rooms. */
    spaceGeneration?: number;
    /** The message box that saved it as it was left. */
    savedBy?: string;
}

function isBlank(message: string): boolean {
    return message.replace(/<br\s*\/?>/gi, "").trim().length === 0;
}

export class ComposerDraftStore {
    private readonly drafts = new Map<string, ComposerDraft>();

    /**
     * Keeps the draft of a conversation; an empty draft removes it. One a message box saved as it was left (`savedBy`) is
     * kept even when empty: a send still going up may have to give its reply back to it.
     */
    save(roomId: string, draft: ComposerDraft): void {
        if (isBlank(draft.message) && draft.replyingToMessageId === null && draft.savedBy === undefined) {
            this.drafts.delete(roomId);
            return;
        }
        this.drafts.set(roomId, { ...draft });
    }

    /**
     * The draft of a conversation. A draft written in another space generation than the current one
     * is dropped and not returned.
     */
    load(roomId: string, currentSpaceGeneration?: number): ComposerDraft | undefined {
        const draft = this.drafts.get(roomId);
        if (!draft) return undefined;
        if (draft.spaceGeneration !== undefined && draft.spaceGeneration !== currentSpaceGeneration) {
            this.drafts.delete(roomId);
            return undefined;
        }
        return { ...draft };
    }

    /** Adds a reply to the draft only while it is still the one `savedBy` wrote and has none. */
    addReplyIfSavedBy(roomId: string, savedBy: string, replyingToMessageId: string): void {
        const draft = this.drafts.get(roomId);
        if (draft?.savedBy === savedBy && draft.replyingToMessageId === null) {
            this.drafts.set(roomId, { ...draft, replyingToMessageId });
        }
    }

    /**
     * Removes the draft once its message was sent (or dropped), unless the draft has changed since,
     * so a newer draft written while a file was uploading is kept.
     */
    clearIfUnchanged(roomId: string, message: string): void {
        const draft = this.drafts.get(roomId);
        if (draft && draft.message === message) {
            this.drafts.delete(roomId);
        }
    }

    clear(roomId: string): void {
        this.drafts.delete(roomId);
    }
}

/** This tab's drafts. Never persisted, never shared with other tabs. */
export const composerDraftStore = new ComposerDraftStore();
