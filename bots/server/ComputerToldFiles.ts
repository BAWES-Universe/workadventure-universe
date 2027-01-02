/**
 * What a job's agent has been told of its files (`ComputerRunner`), kept in the shared store so a restarted bot server does not tell it again. Nothing depends on it: with the
 * store away the worker's own memory serves, and the worst of it is a place of a file said twice. What is kept are one-way marks, never a file's name or path, and they go when
 * the job ends.
 */

/** The calls used of the shared store's client. */
export interface ToldFilesRedis {
    sMembers(key: string): Promise<string[]>;
    sAdd(key: string, members: string[]): Promise<number>;
    expire(key: string, seconds: number): Promise<unknown>;
    del(key: string): Promise<unknown>;
}

export interface ToldFilesStore {
    read(jobId: string): Promise<string[]>;
    add(jobId: string, keys: string[]): Promise<void>;
    /** The job is over: what was kept for it goes. */
    drop(jobId: string): Promise<void>;
}

/** Longer than a job lives (it may wait paused for weeks): the end of what a job that ended with nobody working it leaves behind. */
const KEPT_SECONDS = 60 * 24 * 60 * 60;

const keyOf = (jobId: string): string => `computer:files-told:${jobId}`;

export class RedisToldFilesStore implements ToldFilesStore {
    /** `timeoutMs`: a store that is up but does not answer never holds a job up. */
    constructor(private redis: () => ToldFilesRedis | null, private timeoutMs = 1000) {}

    private async within<T>(call: Promise<T>, otherwise: T): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<T>((resolve) => {
            timer = setTimeout(() => resolve(otherwise), this.timeoutMs);
            timer.unref?.();
        });
        try {
            return await Promise.race([call.catch(() => otherwise), late]);
        } finally {
            clearTimeout(timer);
        }
    }

    async read(jobId: string): Promise<string[]> {
        const client = this.redis();
        return client ? this.within(client.sMembers(keyOf(jobId)), []) : [];
    }

    async add(jobId: string, keys: string[]): Promise<void> {
        const client = this.redis();
        if (!client || keys.length === 0) return;
        const key = keyOf(jobId);
        await this.within(
            client.sAdd(key, keys).then(() => client.expire(key, KEPT_SECONDS)),
            undefined
        );
    }

    async drop(jobId: string): Promise<void> {
        const client = this.redis();
        if (client) await this.within(client.del(keyOf(jobId)), undefined);
    }
}
