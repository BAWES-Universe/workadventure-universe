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

    constructor() {
        this.initDatabase();
    }

    private initDatabase() {
        const request = indexedDB.open("ChatDraftsDB", 1);

        request.onupgradeneeded = (event) => {
            const db = (event.target as IDBOpenDBRequest).result;
            if (!db.objectStoreNames.contains("drafts")) {
                db.createObjectStore("drafts", { keyPath: "id" });
            }
        };

        request.onsuccess = (event) => {
            this.db = (event.target as IDBOpenDBRequest).result;
        };

        request.onerror = (event) => {
            console.error("Error while opening IndexedDB :", event);
        };
    }

    public saveDraft(draft: DraftMessage) {
        if (!this.db) return;
        const transaction = this.db.transaction("drafts", "readwrite");
        const store = transaction.objectStore("drafts");

        store.put(draft);
    }

    public async loadDraft(id: string): Promise<DraftMessage | null> {
        return new Promise((resolve, reject) => {
            if (!this.db) {
                resolve(null);
                return;
            }

            const transaction = this.db.transaction("drafts", "readonly");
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

    /** Writes the draft worked out from the saved one, reading and writing in ONE transaction. */
    public updateDraft(id: string, next: (saved: DraftMessage | undefined) => DraftMessage): Promise<void> {
        return new Promise((resolve, reject) => {
            if (!this.db) {
                resolve();
                return;
            }
            const transaction = this.db.transaction("drafts", "readwrite");
            const store = transaction.objectStore("drafts");
            const request = store.get(id);
            request.onsuccess = (event) => {
                store.put(next((event.target as IDBRequest).result as DraftMessage | undefined));
            };
            transaction.oncomplete = () => resolve();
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
