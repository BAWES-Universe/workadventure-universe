/**
 * The game's own switch for drawing a Brick's cards (`REPLY_CARDS_ENABLED`, off unless the server config says true). Read from the page's
 * configuration when asked, so a game without it (or a test) simply has cards off. It is independent of the bot server's switch: with
 * either off, the reply shows as the words it always carried.
 */
export function replyCardsOn(): boolean {
    return (
        (globalThis as { window?: { env?: { REPLY_CARDS_ENABLED?: unknown } } }).window?.env?.REPLY_CARDS_ENABLED ===
        true
    );
}
