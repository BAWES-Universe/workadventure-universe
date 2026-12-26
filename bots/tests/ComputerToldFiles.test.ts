import { describe, expect, it, vi } from 'vitest';
import { RedisToldFilesStore } from '../server/ComputerToldFiles';

describe('what a job’s agent was told of its files, kept for the next worker', () => {
    it('is kept by job, with an end', async () => {
        const redis = { sMembers: vi.fn(async () => ['at:Inputs/j/a']), sAdd: vi.fn(async () => 1), expire: vi.fn(async () => true), del: vi.fn(async () => 1) };
        const store = new RedisToldFilesStore(() => redis);
        await store.add('j', ['out:b']);
        expect(redis.sAdd).toHaveBeenCalledWith('computer:files-told:j', ['out:b']);
        expect(redis.expire).toHaveBeenCalledWith('computer:files-told:j', 60 * 24 * 60 * 60);
        await expect(store.read('j')).resolves.toEqual(['at:Inputs/j/a']);
        await store.drop('j');
        expect(redis.del).toHaveBeenCalledWith('computer:files-told:j');
    });
    it('is empty without a store, and one that never answers does not hold the job', async () => {
        await expect(new RedisToldFilesStore(() => null).read('j')).resolves.toEqual([]);
        const silent = { sMembers: () => new Promise<string[]>(() => undefined), sAdd: async () => 0, expire: async () => false, del: async () => 0 };
        await expect(new RedisToldFilesStore(() => silent, 5).read('j')).resolves.toEqual([]);
    });
});
