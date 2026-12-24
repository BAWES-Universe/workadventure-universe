import type { MatrixChatMessage } from "./MatrixChatMessage";

/**
 * How long a gallery waits, live, with nothing new arriving, for the rest of its files. They are sent back to back, so this
 * only matters when one is late or never comes (it did not go); after it the gallery is shown with what arrived.
 */
export const MEDIA_GROUP_QUIET_MS = 4000;
/** The longest a gallery is held in all, however slowly its files keep arriving: a send never keeps the chat waiting longer than this. */
export const MEDIA_GROUP_MAX_HOLD_MS = 20000;

/** What a `MediaGroupAssembler` knew, set aside while the list it served is built again. */
export interface AssemblerState {
    held: Map<string, Held>;
    heldIds: Set<string>;
    leads: Map<string, MatrixChatMessage>;
    memberOf: Map<string, MatrixChatMessage>;
    removed: Set<string>;
    conflicted: Set<string>;
}

interface Held {
    members: MatrixChatMessage[];
    total: number;
    /** Whether any file of the send arrived live (not read while catching up): a send made only of caught-up files is never told about. */
    isFresh: boolean;
    /** The send was told about already (a file of it arrived before its keys did): it is not told again. */
    silent: boolean;
    quietTimer: ReturnType<typeof setTimeout> | undefined;
    maxTimer: ReturnType<typeof setTimeout> | undefined;
    /** When each wait ends, kept so that the waits go on where they were when the list is built again and that fails. */
    quietAt: number;
    maxAt: number;
}

/**
 * Joins the messages of one send (the same sender and the same `universe.send_group`) into one gallery message: the first of
 * them stays in the list, the others are kept inside it, in the order they arrived (a send is posted in the order the files
 * were picked). Only the same sender can join a send.
 */
export class MediaGroupAssembler {
    private readonly held = new Map<string, Held>();
    /** The ids of the messages held, waiting for the rest of their send. */
    private readonly heldIds = new Set<string>();
    /** The gallery each send became, by the send: a file that comes in late joins it, instead of standing alone. */
    private readonly leads = new Map<string, MatrixChatMessage>();
    /** The gallery a message is kept inside (the ids of those messages are not in the list, so a repeat of one is told by this). */
    private readonly memberOf = new Map<string, MatrixChatMessage>();
    /** The files of a send that were deleted while it was held or shown: one that comes again (after a sync) is not shown again. */
    private readonly removed = new Set<string>();
    /** The sends whose files do not agree on how many there are: all their files stay plain messages. */
    private readonly conflicted = new Set<string>();
    /** Whether a gallery that was held is told about, by the gallery: read once by the room that shows it. */
    private readonly releasedFresh = new WeakMap<MatrixChatMessage, boolean>();
    /** Set when the chat is closed: nothing set aside for a rebuild of its list comes back to wait again. */
    private disposed = false;

    /** `show` gets a gallery that was held while it waited for its last messages. */
    constructor(
        private readonly show: (lead: MatrixChatMessage, isFresh: boolean) => void,
        private readonly quietMs = MEDIA_GROUP_QUIET_MS,
        private readonly maxHoldMs = MEDIA_GROUP_MAX_HOLD_MS,
        /** How many files of this file's send are known never to have been sent: the send is whole without them. */
        private readonly notSent: (file: MatrixChatMessage) => number = () => 0
    ) {}

    private static key(message: MatrixChatMessage): string | undefined {
        const tag = message.groupTag;
        return tag ? `${message.senderId ?? ""}|${tag.id}` : undefined;
    }

    /** Whether this message is already kept inside a gallery, or held for one (it came again, for instance after a sync). */
    hasJoined(messageId: string): boolean {
        return this.memberOf.has(messageId) || this.heldIds.has(messageId) || this.removed.has(messageId);
    }

    /**
     * A message of a send that is held, waiting for its other files, or kept inside a gallery (not its first file, which is in the
     * list): the room reads it to apply an edit that arrived before the gallery was shown.
     */
    find(messageId: string): MatrixChatMessage | undefined {
        for (const held of this.held.values()) {
            const file = held.members.find((member) => member.id === messageId);
            if (file) return file;
        }
        return this.memberOf.get(messageId)?.galleryMessages?.find((member) => member.id === messageId);
    }

    /** The gallery that keeps this message inside it, when it is not its first file. */
    galleryOf(messageId: string): MatrixChatMessage | undefined {
        return this.memberOf.get(messageId);
    }

    /** The list is built again: nothing held or joined before it applies. */
    reset() {
        this.discard(this.detach());
    }

    /**
     * The list is going to be built again: what is held and joined so far is set aside, so that the new list starts clean, and kept in case
     * the new list cannot be built (`restore`) or let go once it is (`discard`).
     */
    detach(): AssemblerState {
        const state: AssemblerState = {
            held: new Map(this.held),
            heldIds: new Set(this.heldIds),
            leads: new Map(this.leads),
            memberOf: new Map(this.memberOf),
            removed: new Set(this.removed),
            conflicted: new Set(this.conflicted),
        };
        state.held.forEach((held) => {
            clearTimeout(held.quietTimer);
            clearTimeout(held.maxTimer);
        });
        this.held.clear();
        this.heldIds.clear();
        this.leads.clear();
        this.memberOf.clear();
        this.removed.clear();
        this.conflicted.clear();
        return state;
    }

    /** The new list could not be built and the old one is shown again: what it held and joined is as it was, and the waits go on where they were. */
    restore(state: AssemblerState) {
        // The chat was closed while its list was being built again: nothing is waited for any more
        if (this.disposed) {
            this.discard(state);
            return;
        }
        this.reset();
        state.leads.forEach((lead, key) => this.leads.set(key, lead));
        state.memberOf.forEach((lead, id) => this.memberOf.set(id, lead));
        state.removed.forEach((id) => this.removed.add(id));
        state.conflicted.forEach((key) => this.conflicted.add(key));
        state.heldIds.forEach((id) => this.heldIds.add(id));
        const now = Date.now();
        const over: string[] = [];
        state.held.forEach((held, key) => {
            this.held.set(key, held);
            if (held.quietAt <= now || held.maxAt <= now) {
                over.push(key);
                return;
            }
            held.quietTimer = setTimeout(() => this.release(key), held.quietAt - now);
            held.maxTimer = setTimeout(() => this.release(key), held.maxAt - now);
        });
        // A wait that ended while the list was being built again ends now
        over.forEach((key) => this.release(key));
    }

    /** The new list was built: the files that were only held for the old one are let go (they were never in a list). */
    discard(state: AssemblerState) {
        state.held.forEach((held) => held.members.forEach((member) => member.destroy()));
    }

    /**
     * Messages read from the history, oldest first: whole sends are joined at once, nothing is held. A send of which only some files
     * are in what was read (the rest are older or newer than this page) stays as plain messages: nothing is lost, it is only not tiled.
     */
    joinHistory(messages: MatrixChatMessage[]): MatrixChatMessage[] {
        // The messages of each send, up to the number the send says it has (more is not believed).
        const groups = new Map<string, MatrixChatMessage[]>();
        // A send whose files do not agree on how many there are cannot be trusted: all its files stay plain messages.
        const totals = new Map<string, number>();
        const conflicting = new Set<string>();
        for (const message of messages) {
            const key = MediaGroupAssembler.key(message);
            const total = message.groupTag?.total;
            if (key === undefined || total === undefined) continue;
            if (totals.get(key) !== undefined && totals.get(key) !== total) conflicting.add(key);
            totals.set(key, total);
        }
        for (const message of messages) {
            const key = MediaGroupAssembler.key(message);
            if (key === undefined || conflicting.has(key)) continue;
            const members = groups.get(key) ?? [];
            if (members.length < (message.groupTag?.total ?? 0)) members.push(message);
            groups.set(key, members);
        }
        const list: MatrixChatMessage[] = [];
        for (const message of messages) {
            const key = MediaGroupAssembler.key(message);
            const members = key === undefined || conflicting.has(key) ? undefined : groups.get(key);
            const whole =
                members !== undefined &&
                (members.length === message.groupTag?.total ||
                    (members.length > 1 && members.length + this.notSent(message) === message.groupTag?.total));
            if (key === undefined || members === undefined || !whole || !members.includes(message)) {
                list.push(message);
            } else if (members[0] === message) {
                // The first file of a whole send stands for all of them; the others are kept inside it.
                this.join(members);
                list.push(message);
            }
        }
        return list;
    }

    /**
     * A message that just arrived. Returns what to add to the list now: the message itself, or a finished gallery. A message that is
     * part of a send still waiting for its other files is held, and one that is a late file of a gallery already shown joins it
     * (nothing is returned for either).
     */
    addLive(message: MatrixChatMessage, isFresh = true): MatrixChatMessage | undefined {
        const key = MediaGroupAssembler.key(message);
        const tag = message.groupTag;
        if (key === undefined || tag === undefined || this.conflicted.has(key)) return message;
        const lead = this.leads.get(key);
        // A file that does not agree with its send on how many files there are is not part of it, and neither is the send
        // (which of the numbers is true is not known): the files waiting for it are shown as they are, and the send stays apart.
        const known = lead ? lead.groupTag?.total : this.held.get(key)?.total;
        if (known !== undefined && known !== tag.total) {
            if (!lead) this.splitHeld(key);
            return message;
        }
        if (lead) {
            // The send was shown already (a file came late): it goes inside, so it never stands alone next to its own gallery.
            if (lead.joinLateFile(message, (id) => this.removed.add(id))) {
                this.memberOf.set(message.id, lead);
                // Deleted on the way in (the person deleted this send): if the chat server refuses, it is shown again like the others
                if (lead.isGone) this.removed.add(message.id);
                return undefined;
            }
            return message;
        }
        let held = this.held.get(key);
        if (!held) {
            held = {
                members: [],
                total: tag.total,
                isFresh,
                silent: false,
                quietTimer: undefined,
                maxTimer: undefined,
                quietAt: 0,
                maxAt: Date.now() + this.maxHoldMs,
            };
            this.held.set(key, held);
            const heldKey = key;
            held.maxTimer = setTimeout(() => this.release(heldKey), this.maxHoldMs);
        }
        held.isFresh = held.isFresh || isFresh;
        held.members.push(message);
        this.heldIds.add(message.id);
        clearTimeout(held.quietTimer);
        if (held.members.length >= held.total) return this.release(key, false);
        this.armQuiet(key, held);
        return undefined;
    }

    /** Whether a gallery that was held is to be told about (the first file alone does not decide it); read once, by the room that shows it. */
    takeFresh(lead: MatrixChatMessage): boolean | undefined {
        const fresh = this.releasedFresh.get(lead);
        this.releasedFresh.delete(lead);
        return fresh;
    }

    /**
     * A file, listed on its own, turned out after a late decryption to be one of a send. It goes with its send: inside the gallery the
     * send became, or with the files held for it (`leaveList` takes it out of the list first, as then it is no longer a message of
     * its own). Alone so far, it stands for its send, and the files that come after it join it. Returns whether it left the list.
     */
    reconcile(message: MatrixChatMessage, leaveList: (left: MatrixChatMessage) => void): boolean {
        const key = MediaGroupAssembler.key(message);
        const tag = message.groupTag;
        if (key === undefined || tag === undefined || this.conflicted.has(key)) return false;
        const lead = this.leads.get(key);
        const held = this.held.get(key);
        const known = lead ? lead.groupTag?.total : held?.total;
        if (known !== undefined && known !== tag.total) return false;
        if (lead && lead !== message) {
            if (lead.isGone) return false;
            if ((message.date?.getTime() ?? 0) < (lead.date?.getTime() ?? 0)) {
                // It was sent before the file that stands for the send (the first file, with the words, came late through decryption):
                // it becomes the gallery, with its own words, and the file that was the gallery goes inside it.
                if (lead.memberCount >= tag.total || message.memberCount > 1) return false;
                const members = lead.stepDown();
                leaveList(lead);
                message.joinGroup([message, ...members]);
                this.leads.set(key, message);
                members.forEach((member) => this.memberOf.set(member.id, message));
                message.onMembersChanged?.();
                return true;
            }
            // Taken out of the list only once it is inside: when it cannot join, it stays where it can be seen
            if (!lead.joinLateFile(message, (id) => this.removed.add(id))) return false;
            this.memberOf.set(message.id, lead);
            leaveList(message);
            return true;
        }
        if (held) {
            leaveList(message);
            // In the order the files were sent
            const sentAt = message.date?.getTime() ?? 0;
            let at = held.members.length;
            while (at > 0 && (held.members[at - 1].date?.getTime() ?? 0) > sentAt) at--;
            held.members.splice(at, 0, message);
            this.heldIds.add(message.id);
            // Told of already by this file: the gallery is not told of again (a file that was never told of leaves the choice to the others)
            if (message.notified) held.silent = true;
            clearTimeout(held.quietTimer);
            if (held.members.length >= held.total) this.release(key);
            else this.armQuiet(key, held);
            return true;
        }
        // Nothing of its send is here yet: it stands for it
        this.leads.set(key, message);
        return false;
    }

    private armQuiet(key: string, held: Held) {
        held.quietAt = Date.now() + this.quietMs;
        held.quietTimer = setTimeout(() => this.release(key), this.quietMs);
    }

    /** Files of a send that disagree on how many there are: the ones waiting are shown as they are, and the send takes no more. */
    private splitHeld(key: string) {
        this.conflicted.add(key);
        const held = this.held.get(key);
        if (!held) return;
        clearTimeout(held.quietTimer);
        clearTimeout(held.maxTimer);
        this.held.delete(key);
        held.members.forEach((member) => {
            this.heldIds.delete(member.id);
            this.show(member, held.isFresh && !held.silent);
        });
    }

    /**
     * A file whose deletion was undone, built again from its event: it goes back inside its send (held or shown), unless the send was
     * deleted since: then it stands alone, where it can be seen, and is not deleted a second time (it would fail again, and again).
     */
    addRestored(message: MatrixChatMessage): MatrixChatMessage | undefined {
        const key = MediaGroupAssembler.key(message);
        const lead = key === undefined ? undefined : this.leads.get(key);
        if (lead?.isGone) return message;
        return this.addLive(message, false);
    }

    /**
     * A message of a send was deleted by someone else, or by its sender in another app: the send stops showing it, whether the file is
     * still held (waiting for the rest of its send) or kept inside a gallery that is shown. Returns that file when it was one of them
     * (never a gallery's first file, which is in the list and is deleted there). The file is let go: it is in no list.
     */
    forget(messageId: string): MatrixChatMessage | undefined {
        let file: MatrixChatMessage | undefined;
        const lead = this.memberOf.get(messageId);
        if (lead) {
            this.memberOf.delete(messageId);
            file = lead.dropFromGroup(messageId);
        } else {
            file = this.dropHeld(messageId);
        }
        if (lead || file) this.removed.add(messageId);
        file?.destroy();
        return file;
    }

    /**
     * A deletion was undone (the server refused it): the file can be shown again. Returns whether it was one this had dropped; the room
     * then builds the file again from its event and hands it to `addLive`.
     */
    undoForget(messageId: string): boolean {
        // A file that was not taken out of its gallery (the deletion never got that far) stays a member of it
        const wasForgotten = this.removed.delete(messageId);
        if (wasForgotten) this.memberOf.delete(messageId);
        return wasForgotten;
    }

    private dropHeld(messageId: string): MatrixChatMessage | undefined {
        for (const [key, held] of this.held) {
            const file = held.members.find((member) => member.id === messageId);
            if (!file) continue;
            held.members = held.members.filter((member) => member !== file);
            this.heldIds.delete(messageId);
            if (held.members.length === 0) {
                clearTimeout(held.quietTimer);
                clearTimeout(held.maxTimer);
                this.held.delete(key);
            }
            return file;
        }
        return undefined;
    }

    dispose() {
        this.disposed = true;
        for (const held of this.held.values()) {
            clearTimeout(held.quietTimer);
            clearTimeout(held.maxTimer);
            // They were never in the list, so nothing else lets go of them.
            held.members.forEach((member) => member.destroy());
        }
        this.held.clear();
        this.heldIds.clear();
    }

    private release(key: string, announce = true): MatrixChatMessage | undefined {
        const held = this.held.get(key);
        if (!held) return undefined;
        clearTimeout(held.quietTimer);
        clearTimeout(held.maxTimer);
        this.held.delete(key);
        held.members.forEach((member) => this.heldIds.delete(member.id));
        this.join(held.members);
        const fresh = held.isFresh && !held.silent;
        this.releasedFresh.set(held.members[0], fresh);
        if (announce) this.show(held.members[0], fresh);
        return held.members[0];
    }

    private join(members: MatrixChatMessage[]) {
        // Shown alone (the rest of its send was late), the first file still stands for its send: a file that comes later joins it
        const key = MediaGroupAssembler.key(members[0]);
        if (key !== undefined) this.leads.set(key, members[0]);
        if (members.length < 2) return;
        members[0].joinGroup(members);
        members.slice(1).forEach((member) => this.memberOf.set(member.id, members[0]));
    }
}
