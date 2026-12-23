/**
 * The files this bot server uploaded itself for what a Brick sends. Orbit is told when a file it lists is one of them
 * (ChatFileKeeper), and only then may it leave the uploader when its row goes: a link a Brick only sent on may be somebody
 * else's. Kept in memory: a file sent after a restart but made before it is simply left where it is.
 */
const MAX_KEPT = 10_000;
const uploaded = new Set<string>();

export function noteOwnUpload(location: string): void {
    uploaded.delete(location);
    uploaded.add(location);
    if (uploaded.size > MAX_KEPT) uploaded.delete(uploaded.values().next().value!);
}

export function isOwnUpload(location: string): boolean {
    return uploaded.has(location);
}
