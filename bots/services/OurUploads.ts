/**
 * The files this bot server uploaded itself for what a Brick sends one person. Orbit is told when a file it lists is one of
 * them (ChatFileKeeper), and only then may it leave the uploader when its row goes: a link a Brick only sent on may be
 * somebody else's. So each is kept with the Brick it was uploaded for and the person, and counts for those two alone. Kept in
 * memory: a file sent after a restart but made before it is simply left where it is.
 */
const MAX_KEPT = 10_000;
const uploaded = new Set<string>();

const keyOf = (location: string, botId: string, person: string): string => JSON.stringify([botId, person, location]);

export function noteOwnUpload(location: string, botId: string, person: string): void {
    const key = keyOf(location, botId, person);
    uploaded.delete(key);
    uploaded.add(key);
    if (uploaded.size > MAX_KEPT) uploaded.delete(uploaded.values().next().value!);
}

export function isOwnUpload(location: string, botId: string, person: string): boolean {
    return uploaded.has(keyOf(location, botId, person));
}
