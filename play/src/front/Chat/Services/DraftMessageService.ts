import { asError } from "catch-unknown";

export type DraftMessage = {
    id: string;
    roomId: string;
    userId: string | null;
    message: string;
    replyingToMessageId?: string | null;
    /** The message box that saved it as it was left. */
    savedBy?: string;
};

class DraftMessageService {
    private db: IDBDatabase | null = null;
    private readonly opened: Promise<IDBDatabase>;

    constructor() {
        this.opened = new Promise((resolve, reject) => {
            this.initDatabase(resolve, reject);
        });
        this.opened.catch((error) => console.error("Error while opening IndexedDB :", error));
    }

    private initDatabase(resolve: (db: IDBDatabase) => void, reject: (error: Error) => void) {
        const request = indexedDB.open("ChatDraftsDB", 1);

        request.onupgradeneeded = (event) => {
            const db = (event.target as IDBOpenDBRequest).result;
            if (!db.objectStoreNames.contains("drafts")) {
                db.createObjectStore("drafts", { keyPath: "id" });
            }
        };

        request.onsuccess = (event) => {
            this.db = (event.target as IDBOpenDBRequest).result;
            resolve(this.db);
        };

        request.onerror = (event) => reject(asError(event));
    }

    /**
     * Resolves once the draft is committed, and rejects when it could not be kept: await it before giving up the only
     * other copy of the words. A caller that does not wait loses nothing more than the draft.
     */
    public saveDraft(draft: DraftMessage): Promise<void> {
        const write = (db: IDBDatabase) =>
            new Promise<void>((resolve, reject) => {
                const transaction = db.transaction("drafts", "readwrite");
                transaction.oncomplete = () => resolve();
                transaction.onerror = (event) => reject(asError(event));
                transaction.onabort = (event) => reject(asError(event));
                transaction.objectStore("drafts").put(draft);
            });
        // An open database is written to at once, so that saves and deletes keep their order.
        const saved = this.db ? write(this.db) : this.opened.then(write);
        saved.catch((error) => console.warn("Could not save the draft:", error));
        return saved;
    }

    public async loadDraft(id: string): Promise<DraftMessage | null> {
        const db = this.db ?? (await this.opened.catch(() => null));
        return new Promise((resolve, reject) => {
            if (!db) {
                resolve(null);
                return;
            }

            const transaction = db.transaction("drafts", "readonly");
            const store = transaction.objectStore("drafts");

            const request = store.get(id);
            request.onsuccess = (event) => {
                const draft = (event.target as IDBRequest).result;
                if (!draft) {
                    resolve(null);
                    return;
                }
                resolve(draft);
            };

            request.onerror = (event) => {
                console.error("Error while loading draft:", event);
                reject(asError(event));
            };
        });
    }

    /** Read and write in one transaction. Returning undefined leaves the existing draft alone. */
    public async updateDraft(
        id: string,
        next: (saved: DraftMessage | undefined) => DraftMessage | undefined
    ): Promise<boolean> {
        const db = this.db ?? (await this.opened);
        return new Promise((resolve, reject) => {
            const transaction = db.transaction("drafts", "readwrite");
            const store = transaction.objectStore("drafts");
            const request = store.get(id);
            let written = false;
            request.onsuccess = (event) => {
                const draft = next((event.target as IDBRequest).result as DraftMessage | undefined);
                if (draft) {
                    store.put(draft);
                    written = true;
                }
            };
            transaction.oncomplete = () => resolve(written);
            transaction.onerror = (event) => reject(asError(event));
            transaction.onabort = (event) => reject(asError(event));
        });
    }

    /**
     * Deletes the saved draft only while it still says `message`, comparing and deleting in ONE transaction: a draft saved
     * meanwhile by another box (words typed after a send) is never taken with it.
     */
    public deleteDraftIfMessage(id: string, message: string): Promise<void> {
        return new Promise((resolve, reject) => {
            if (!this.db) {
                resolve();
                return;
            }
            const transaction = this.db.transaction("drafts", "readwrite");
            const store = transaction.objectStore("drafts");
            const request = store.get(id);
            request.onsuccess = (event) => {
                const draft = (event.target as IDBRequest).result as DraftMessage | undefined;
                if (draft && draft.message === message) store.delete(id);
            };
            transaction.oncomplete = () => resolve();
            transaction.onerror = (event) => reject(asError(event));
            transaction.onabort = (event) => reject(asError(event));
        });
    }

    /**
     * Adds a reply to the saved draft only while it is still the one `savedBy` wrote and has none, reading and writing in
     * ONE transaction: a draft saved or deleted meanwhile is never written over or brought back.
     */
    public addReplyIfSavedBy(id: string, savedBy: string, replyingToMessageId: string): Promise<void> {
        return new Promise((resolve, reject) => {
            if (!this.db) {
                resolve();
                return;
            }
            const transaction = this.db.transaction("drafts", "readwrite");
            const store = transaction.objectStore("drafts");
            const request = store.get(id);
            request.onsuccess = (event) => {
                const draft = (event.target as IDBRequest).result as DraftMessage | undefined;
                if (draft?.savedBy === savedBy && !draft.replyingToMessageId) {
                    store.put({ ...draft, replyingToMessageId });
                }
            };
            transaction.oncomplete = () => resolve();
            transaction.onerror = (event) => reject(asError(event));
            transaction.onabort = (event) => reject(asError(event));
        });
    }

    public deleteDraft(id: string) {
        if (!this.db) return;

        const transaction = this.db.transaction("drafts", "readwrite");
        const store = transaction.objectStore("drafts");

        store.delete(id);
    }
}

export const draftMessageService = new DraftMessageService();
