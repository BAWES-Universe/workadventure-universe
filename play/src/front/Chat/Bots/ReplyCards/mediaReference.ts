/** The chat server's name in a Matrix account id (`@name:chat.example.com` gives `chat.example.com`), or undefined. */
export function serverOfAccount(accountId: string | null | undefined): string | undefined {
    if (!accountId) return undefined;
    const at = accountId.indexOf(":");
    return at > 0 && at < accountId.length - 1 ? accountId.slice(at + 1) : undefined;
}

/**
 * Whether a picture reference is on this account's OWN chat server (`mxc://<its server>/<id>`). Only our bot server writes a card's picture,
 * and only there: a reference to any other server is never loaded, so a card can never make the game ask a server it does not know.
 */
export function isOwnServerMedia(reference: string | undefined, accountId: string | null | undefined): boolean {
    const own = serverOfAccount(accountId);
    if (!reference || !own) return false;
    const match = /^mxc:\/\/([^/\s]+)\/[^/\s]+$/.exec(reference);
    return match !== null && match[1].toLowerCase() === own.toLowerCase();
}
