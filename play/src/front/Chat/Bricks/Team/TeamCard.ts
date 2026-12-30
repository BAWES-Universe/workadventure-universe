import { z } from "zod";
import { botIdFromChatId } from "../../Bots/BotChatStatus";

const card = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("post"), botId: z.string(), id: z.string().min(1) }),
    z.object({
        kind: z.literal("note"),
        botId: z.string(),
        text: z.string().min(1).max(4000),
        askedBy: z.string().optional(),
    }),
    z.object({ kind: z.literal("open"), botId: z.string(), page: z.enum(["notes", "apps"]) }),
]);
export type TeamCard = z.infer<typeof card>;

/** Read only a local Brick's own card. The room and the person it was meant for are checked separately. */
export function readTeamCard(sender: string | undefined, content: Record<string, unknown>): TeamCard | undefined {
    if (content.msgtype !== "m.notice" && content.msgtype !== "m.text") return;
    const parsed = card.safeParse(content["universe.team"]);
    if (!parsed.success || botIdFromChatId(sender) !== parsed.data.botId) return;
    if (parsed.data.kind === "note" && !parsed.data.text.trim()) return;
    return parsed.data;
}

export function forThisChat(card: TeamCard, id: string, team: boolean, me: string | null): boolean {
    if (card.botId !== id) return false;
    if (card.kind === "open") return true;
    if (card.kind === "post") return team;
    return card.askedBy ? !!me && card.askedBy === me : !team;
}
