import { ABSOLUTE_PUSHER_URL } from "../../../Enum/ComputedConst";
import { localUserStore } from "../../../Connection/LocalUserStore";

/**
 * Takes the file of a message of theirs off the chat server, where deleting the message alone leaves it (game #2044).
 * The game server does it, after the chat server confirms from their chat sign-in that the file is theirs.
 */
export async function removeSentFile(
    content: Record<string, unknown>,
    matrixAccessToken: string | null
): Promise<void> {
    // In an encrypted chat the address comes inside `file`
    const encrypted = content.file as { url?: unknown } | undefined;
    const file = typeof content.url === "string" ? content.url : encrypted?.url;
    if (typeof file !== "string" || !matrixAccessToken) return;
    const response = await fetch(`${ABSOLUTE_PUSHER_URL}chat/file/remove`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: localUserStore.getAuthToken() ?? "" },
        body: JSON.stringify({ matrixAccessToken, file }),
        signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Removing the file answered ${response.status}`);
}
