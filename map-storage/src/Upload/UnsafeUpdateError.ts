/** The store cannot refuse a stale write, so a room's file is not written over: retrying will not change that. */
export class UnsafeUpdateError extends Error {}
