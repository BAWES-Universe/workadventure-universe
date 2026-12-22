/** Where one part of a carried guest chat goes, and whether it is known to have got there. */
export type CarryRecord = { roomId: string; written: boolean };

/**
 * Those records. A claim holds a part to one chat for as long as the homeserver may have it there: `claimCarry` counts in the send
 * that is about to be made to the claimed chat, and `releaseCarry` counts it out again, which is only right when the homeserver
 * certainly did not take it. When none is left and nothing was written, the claim is gone and the part may go to another chat. A send
 * that got no answer is never counted out. "Written" is never taken away.
 */
export interface CarryStore {
    /** The chat this part belongs to: the one given, unless another was claimed before (then nothing is counted and nothing may be sent). */
    claimCarry(key: string, roomId: string): Promise<string>;
    releaseCarry(key: string): Promise<void>;
    markCarried(key: string): Promise<void>;
    getCarriedIn(key: string): Promise<CarryRecord | null>;
}

/** How many records a process keeps when there is no shared store. */
const KEPT_MAX = 5000;

/** The records of one process, for when there is no shared store. */
export class MemoryCarryStore implements CarryStore {
    private readonly records = new Map<string, CarryRecord & { open: number }>();

    async claimCarry(key: string, roomId: string): Promise<string> {
        const record = this.records.get(key) ?? { roomId, written: false, open: 0 };
        this.records.set(key, record);
        if (this.records.size > KEPT_MAX) this.records.delete(this.records.keys().next().value!);
        if (record.roomId === roomId) record.open++;
        return record.roomId;
    }

    async releaseCarry(key: string): Promise<void> {
        const record = this.records.get(key);
        if (record && --record.open <= 0 && !record.written) this.records.delete(key);
    }

    async markCarried(key: string): Promise<void> {
        const record = this.records.get(key);
        if (record) record.written = true;
    }

    async getCarriedIn(key: string): Promise<CarryRecord | null> {
        const record = this.records.get(key);
        return record ? { roomId: record.roomId, written: record.written } : null;
    }
}
