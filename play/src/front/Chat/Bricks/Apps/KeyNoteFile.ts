import { ABSOLUTE_PUSHER_URL } from "../../../Enum/ComputedConst";
import { localUserStore } from "../../../Connection/LocalUserStore";

/** How long to wait before each further try. */
const RETRY_WAITS_MS = [2_000, 10_000, 30_000, 120_000];

/**
 * Takes the file of a message of theirs off the chat server, where deleting the message alone leaves it (game #2044).
 * The game server does it, after the chat server confirms from their chat sign-in that the file is theirs. A try that
 * fails is made again in the background (removing twice is harmless); `afterFirstTry` runs whatever the first one did.
 */
export async function removeSentFile(
    content: Record<string, unknown>,
    accessToken: () => string | null,
    afterFirstTry: () => void
): Promise<void> {
    // Read now, before the message is deleted and its content emptied. In an encrypted chat it comes inside `file`
    const encrypted = content.file as { url?: unknown } | undefined;
    const file = typeof content.url === "string" ? content.url : encrypted?.url;
    if (typeof file !== "string") {
        afterFirstTry();
        return;
    }
    let failure = await ask(file, accessToken());
    afterFirstTry();
    for (const wait of RETRY_WAITS_MS) {
        if (!failure) return;
        // eslint-disable-next-line no-await-in-loop -- one try after the other, on purpose
        await new Promise<void>((resolve) => {
            setTimeout(resolve, wait);
        });
        // eslint-disable-next-line no-await-in-loop
        failure = await ask(file, accessToken());
    }
    if (failure) throw failure;
}

/** One try: what went wrong, or nothing when the file is gone. */
async function ask(file: string, matrixAccessToken: string | null): Promise<Error | undefined> {
    // By hand: AbortSignal.timeout() is not in Safari 15
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
        const response = await fetch(`${ABSOLUTE_PUSHER_URL}chat/file/remove`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: localUserStore.getAuthToken() ?? "" },
            body: JSON.stringify({ matrixAccessToken, file }),
            signal: controller.signal,
        });
        return response.ok ? undefined : new Error(`Removing the file answered ${response.status}`);
    } catch (error) {
        return error instanceof Error ? error : new Error(String(error));
    } finally {
        clearTimeout(timeout);
    }
}
