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

/** Only the game's authorized single-version response may include the owner's other pictures. */
export const pictureChoice = z.enum(["auto", "moment1", "moment2", "moment3", "own"]);
export const versionPictureAnswer = z.object({
    createdAt: z.string(),
    picture: z.string().nullable(),
    line: cardPreview.line,
    /** The Brick's newer description, offered beside the owner's own; the owner is told of it alone. */
    suggestion: z.string().nullish().catch(undefined),
    credit: z.string().optional(),
    title: z.string().nullish(),
    pictures: z
        .object({
            card: z.string().nullable(),
            clip: z.string().nullable(),
            link: z.string().nullish(),
            choice: pictureChoice.optional(),
            automatic: z.string().nullish(),
            moments: z.array(z.string()).max(3).optional(),
        })
        .optional()
        .catch(undefined),
});
export const pictureChange = {
    choice: pictureChoice.optional(),
    image: z
        .string()
        .max(4 * Math.ceil((10 * 1024 * 1024) / 3) + 40)
        .regex(/^data:image\/(png|jpeg|webp);base64,/)
        .optional(),
    line: z.string().max(4096).nullish(),
    /** The offered description that Share has now shown: it is not shown again. */
    seenSuggestion: z.string().max(4096).optional(),
};
export type PictureChange = z.infer<z.ZodObject<typeof pictureChange>>;
export type PictureChoice = z.infer<typeof pictureChoice>;
export type VersionPictureAnswer = z.infer<typeof versionPictureAnswer>;
export const PICTURE_EDIT_TYPE = "application/vnd.universe.picture+json";
