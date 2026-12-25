import { ArtifactRequestError, fetchArtifactVersions, type ArtifactChat } from "./ArtifactApi";

/** Kept while the game is open: a version's date never changes, however often its card scrolls by. */
const kept = new Map<string, Promise<string | undefined>>();

/**
 * When a card's version was made, for the line under its title. Asked from the list of versions, which holds no page
 * and does not count as opening it. Undefined when this person may not see that version, or it could not be asked.
 */
export function versionMadeAt(
    id: string,
    version: number,
    chat: ArtifactChat | undefined
): Promise<string | undefined> {
    const key = `${id}|${version}|${chat?.kind ?? ""}|${chat?.ref ?? ""}`;
    const known = kept.get(key);
    if (known) return known;
    const asked = fetchArtifactVersions(id, chat)
        .then((versions) => versions.find((made) => made.number === version)?.createdAt)
        .catch((error: unknown) => {
            // Not reached: asked again next time. Refused or gone: kept.
            if (!(error instanceof ArtifactRequestError && error.notAvailable)) kept.delete(key);
            return undefined;
        });
    kept.set(key, asked);
    return asked;
}

/** Only for tests. */
export function forgetVersionDates(): void {
    kept.clear();
}
