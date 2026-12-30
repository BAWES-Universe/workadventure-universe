import { z } from "zod";

/** Orbit generates these addresses from its storage config. Never accept them from chat messages or user input. */
export const cardPreview = {
    pictures: z
        .object({
            card: z.string().nullable(),
            clip: z.string().nullable(),
        })
        .optional()
        .catch(undefined),
    line: z.string().nullish().catch(undefined),
};

export type CardPictures = NonNullable<z.infer<typeof cardPreview.pictures>>;
