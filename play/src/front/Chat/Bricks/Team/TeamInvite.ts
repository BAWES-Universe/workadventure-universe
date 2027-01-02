import { botIdFromChatId } from "../../Bots/BotChatStatus";

/**
 * Whether an invitation is one into a Brick's team chat (step 2), which is joined at once: a Brick invites people to
 * nothing else, and only the bot server can speak as a Brick on the game's own chat server. A direct chat is not one.
 */
export function isTeamChatInvite(
    sender: string | null | undefined,
    content: { is_direct?: unknown } | undefined,
    server?: string | null
): boolean {
    return content?.is_direct !== true && botIdFromChatId(sender, server) !== undefined;
}
