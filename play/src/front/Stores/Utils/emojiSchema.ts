import { z } from "zod";

export const isEmoji = z.object({
    emoji: z.string(),
    name: z.string(),
    /** For a universe's own emoji: which one was chosen, as another may hold its name. */
    origin: z.object({ id: z.string(), universeId: z.string() }).optional(),
    /** Its picture then, to show dimmed where it cannot be used. */
    picture: z.string().optional(),
});

export const arrayEmoji = z.array(isEmoji);

export type Emoji = z.infer<typeof isEmoji>;
