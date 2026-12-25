import {
    ArtifactRequestError,
    fetchArtifactPicture,
    type ArtifactChat,
    type ArtifactVersionPicture,
} from "./ArtifactApi";

/** How long an answer is kept: a picture's address changes when its page's sharing does. */
export const PICTURE_KEPT_MS = 5 * 60 * 1000;
/** The most answers kept: the longest ago asked goes first. */
export const PICTURES_KEPT = 500;

/** One question per version and chat, however often its card scrolls by. */
const kept = new Map<string, { at: number; answer: Promise<ArtifactVersionPicture | undefined> }>();

/**
 * When a card's version was made and the picture Orbit took of it. The card shows the image only: the page itself is
 * never read or run here. Undefined when this person may not see that version, or it could not be asked.
 */
export function versionPicture(
    id: string,
    version: number,
    chat: ArtifactChat | undefined
): Promise<ArtifactVersionPicture | undefined> {
    const key = `${id}|${version}|${chat?.kind ?? ""}|${chat?.ref ?? ""}`;
    const known = kept.get(key);
    if (known && Date.now() - known.at < PICTURE_KEPT_MS) return known.answer;
    const answer = fetchArtifactPicture(id, version, chat).catch((error: unknown) => {
        // Not reached: asked again next time. Refused or gone: kept.
        if (!(error instanceof ArtifactRequestError && error.notAvailable)) kept.delete(key);
        return undefined;
    });
    kept.delete(key);
    if (kept.size >= PICTURES_KEPT) kept.delete(kept.keys().next().value as string);
    kept.set(key, { at: Date.now(), answer });
    return answer;
}

/** Only for tests. */
export function forgetVersionPictures(): void {
    kept.clear();
}
