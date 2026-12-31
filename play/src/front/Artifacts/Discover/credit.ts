import { savedWords } from "../../../i18n/savedGallery";

export interface Credited {
    kind: "artifact" | "brick_template";
    makerName: string | null;
    brickName: string | null;
}

/**
 * Who made it, as every list says it: the person with the Brick that made it, or whichever of the two there is a name for.
 * Orbit sends a person's name only where their "Show my name" is on. A template's `brickName` is its own title, so it is
 * credited to its maker alone.
 */
export function creditLine({ kind, makerName, brickName }: Credited, locale: string): string | undefined {
    if (kind === "brick_template") return makerName ?? undefined;
    if (makerName && brickName)
        return savedWords(locale)
            .withBrick.replace("{person}", () => makerName)
            .replace("{brick}", () => brickName);
    return makerName ?? brickName ?? undefined;
}
