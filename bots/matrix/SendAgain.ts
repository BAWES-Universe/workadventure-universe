/**
 * What "Send again" needs to know about the files of a reply that did not arrive (game #2247): which files, and what has been uploaded for each.
 *
 * Kept by the bot server only, never in the chat: a file's source link can carry a signed address. In the shared store when there is one (so a restart or
 * another bot server can still send), and in this process otherwise. A copy made from a person's spreadsheet is the exception: it goes only after its source
 * is asked about again, and that question cannot be written down, so it stays in this process and cannot be sent again after a restart.
 */
import type { PendingMedia } from '../memory/ConversationMemory';

/** How long a file can be sent again. A tool's link does not last much longer, and the file list keeps what did arrive. */
export const SEND_AGAIN_MS = 7 * 24 * 60 * 60 * 1000;
/** Records this process holds at most (the oldest go first). */
const LOCAL_MAX = 500;

export interface UploadedFile {
    mxc: string;
    mimeType: string;
    filename: string;
    size: number;
}

export interface AgainFile {
    /** The name as the row shows it. */
    name: string;
    state: 'arrived' | 'missing' | 'unsure';
    /** It can still be sent. */
    send: boolean;
    item?: PendingMedia;
    /** A copy made from one of their spreadsheets: its item is held in this process only. */
    sheet?: true;
    /** Set once the file is in the chat server's media store: a send again uses this very upload. */
    upload?: UploadedFile;
    /** The transaction id the upload was posted under, so the chat server shows it once. */
    txnId?: string;
    /** The several-files send it belongs to, so a late file joins the others. */
    group?: { id: string; total: number };
}

export interface AgainRecord {
    v: 1;
    botId: string;
    roomId: string;
    person: { matrixUserId: string; uuid: string; name: string | null; isGuest: boolean };
    language: 'en' | 'ar';
    files: AgainFile[];
    /** Messages of this reply's files that are in the chat already: never taken for another file of the same name. */
    arrivedEvents: string[];
    /** Goes up with each edit of the card. */
    round: number;
    at: number;
}

export interface MissingFilesShared {
    rememberMissingFiles?(roomId: string, id: string, value: string, ttlMs: number): Promise<void>;
    /** Null when the shared store holds no such record, undefined when there is no shared store. */
    getMissingFiles?(roomId: string, id: string): Promise<string | null | undefined>;
    forgetMissingFiles?(roomId: string): Promise<void>;
}

export class MissingFilesStore {
    private local = new Map<string, { record: AgainRecord; sheets: Map<number, PendingMedia> }>();

    constructor(private shared: () => MissingFilesShared | undefined) {}

    private static key(roomId: string, id: string): string {
        return `${roomId}|${id}`;
    }

    /** Throws when a shared store that should hold it cannot: then nothing is promised and nothing is sent. */
    async save(id: string, record: AgainRecord, sheets?: Map<number, PendingMedia>): Promise<void> {
        await this.shared()?.rememberMissingFiles?.(record.roomId, id, JSON.stringify(record), SEND_AGAIN_MS);
        const key = MissingFilesStore.key(record.roomId, id);
        const held = sheets ?? this.local.get(key)?.sheets ?? new Map<number, PendingMedia>();
        this.local.delete(key);
        this.local.set(key, { record: JSON.parse(JSON.stringify(record)) as AgainRecord, sheets: held });
        while (this.local.size > LOCAL_MAX) this.local.delete(this.local.keys().next().value!);
    }

    async load(roomId: string, id: string, now = Date.now()): Promise<AgainRecord | null> {
        const stored = await this.shared()?.getMissingFiles?.(roomId, id);
        let record: AgainRecord | null = null;
        if (stored === undefined) {
            const local = this.local.get(MissingFilesStore.key(roomId, id))?.record;
            record = local ? (JSON.parse(JSON.stringify(local)) as AgainRecord) : null;
        } else if (stored !== null) {
            record = JSON.parse(stored) as AgainRecord;
        }
        return record && record.v === 1 && record.at + SEND_AGAIN_MS > now ? record : null;
    }

    /** The file to send for one place in the record, or undefined when this process no longer holds it. */
    itemOf(roomId: string, id: string, index: number, file: AgainFile): PendingMedia | undefined {
        return file.sheet ? this.local.get(MissingFilesStore.key(roomId, id))?.sheets.get(index) : file.item;
    }

    async forgetRoom(roomId: string): Promise<void> {
        for (const key of [...this.local.keys()]) if (key.startsWith(`${roomId}|`)) this.local.delete(key);
        await this.shared()?.forgetMissingFiles?.(roomId);
    }
}
