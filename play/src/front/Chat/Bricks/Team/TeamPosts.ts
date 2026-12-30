import { z } from "zod";
import type { ChatMessage } from "../../Connection/ChatConnection";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { teamAccess, teamView } from "./TeamView";

const post = z.object({
    id: z.string().min(1),
    revision: z.number().int().positive(),
    text: z.string().min(1).max(4000),
    imageEventId: z
        .string()
        .regex(/^\$[^\s]+$/)
        .nullish(),
    imageUrl: z.null().optional(),
    scheduledAt: z.string().nullable(),
    appId: z.string().min(1),
    app: z.string(),
    account: z.string(),
    status: z.enum(["pending", "approved", "stopped", "sent", "paused", "failed", "sending"]),
    by: z.string(),
    at: z.string(),
    approvedBy: z.string().nullable(),
    approvedAt: z.string().nullable(),
    mine: z.boolean(),
    canStop: z.boolean().optional(),
});
const posts = teamAccess.extend({
    posts: z.array(post),
    runners: z.array(z.string()),
    apps: z.array(
        z.object({
            id: z.string(),
            key: z.string().min(1),
            needsSignIn: z.boolean(),
            post: z.enum(["rightAway", "asksFirst", "off"]),
        })
    ),
});
export type TeamPost = z.infer<typeof post>;
export type PostAction = Pick<TeamPost, "id" | "revision"> &
    ({ action: "approve" | "stop" | "takeOver" } | { action: "edit"; text: string });
export function teamPosts(id: string) {
    return teamView<z.infer<typeof posts>, PostAction>(
        id,
        (action) => botApiService.teamPosts(id, action),
        (answer) => posts.parse(answer)
    );
}

/** Look only in this room's messages and its own gallery members. No URL from the card or chat text. */
export function postImage(messages: readonly ChatMessage[], eventId?: string | null): ChatMessage | undefined {
    if (!eventId) return;
    for (const message of messages) {
        const image = (message.galleryMessages ?? [message]).find(
            (item) => item.id === eventId && item.type === "image"
        );
        if (image) return image;
    }
    return;
}
