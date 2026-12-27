/**
 * Takes a file a person sent in chat off the chat server (game #2044: a voice message with a key in it). Deleting the
 * message leaves its file there, where its address still opens it, and only the chat server's admin can remove it. That
 * sign-in lives here, so the browser asks, and only the person who uploaded a file can have it removed.
 */
export interface ChatFileRemovalDeps {
    /** Whose chat sign-in this is, as the chat server says (ChatIdVerifier). */
    whoIs: (accessToken: string) => Promise<string | undefined>;
    /** One call to the chat server as its admin (MatrixProvider). */
    call: (method: "get" | "delete", path: string) => Promise<{ status: number; data: unknown }>;
    domain: string | undefined;
}

export type ChatFileRemoved = "removed" | "not-signed-in" | "not-theirs";

export async function removeOwnChatFile(
    deps: ChatFileRemovalDeps,
    accessToken: string,
    file: string
): Promise<ChatFileRemoved> {
    const userId = await deps.whoIs(accessToken);
    if (!userId) return "not-signed-in";
    const match = /^mxc:\/\/([^/]+)\/([A-Za-z0-9_-]+)$/.exec(file);
    // Only files kept by our own chat server
    if (!match || match[1] !== deps.domain) return "not-theirs";
    const path = `_synapse/admin/v1/media/${encodeURIComponent(match[1])}/${match[2]}`;
    const found = await deps.call("get", path);
    if (found.status === 404) return "removed";
    if (found.status !== 200) throw new Error(`Looking up a chat file answered ${found.status}`);
    const owner = (found.data as { media_info?: { user_id?: unknown } } | null)?.media_info?.user_id;
    if (owner !== userId) return "not-theirs";
    const answer = await deps.call("delete", path);
    if (answer.status !== 200 && answer.status !== 404) {
        throw new Error(`Removing a chat file answered ${answer.status}`);
    }
    return "removed";
}
