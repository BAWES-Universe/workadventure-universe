import { gameManager } from "../../Phaser/Game/GameManager";

const LOOK_EVERY_MS = 1_000;

/**
 * Waits until the direct chat with someone is known here, or for `mostMs`: the other one may be making it right now, and
 * making one too would leave two.
 */
export async function waitForDirectRoom(chatId: string, mostMs = 15_000): Promise<void> {
    const chatConnection = await gameManager.getChatConnection();
    const until = Date.now() + mostMs;
    while (chatConnection.getDirectRoomFor(chatId) === undefined && Date.now() < until) {
        // One look after the other.
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => {
            setTimeout(resolve, LOOK_EVERY_MS);
        });
    }
}
