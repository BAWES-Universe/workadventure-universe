import { localUserStore } from "../Connection/LocalUserStore";
import {
    ArtifactRequestError,
    fetchArtifactPicture,
    type ArtifactChat,
    type ArtifactVersionPicture,
} from "./ArtifactApi";
import { picturesForgotten } from "./picturesForgotten";

/** How long an answer is kept: a picture's address changes when its page's sharing does. */
export const PICTURE_KEPT_MS = 5 * 60 * 1000;
/** The most answers kept: the longest ago asked goes first. */
export const PICTURES_KEPT = 500;

/** A question that did not get through is asked once more after this, for a card that stays on screen. */
export const PICTURE_RETRY_MS = 3000;

/** One question per signed-in person, version and chat, however often its card scrolls by. */
const kept = new Map<string, { at: number; answer: Promise<ArtifactVersionPicture | undefined> }>();

/**
 * When a card's version was made and the picture Orbit took of it. The card shows the image only: the page itself is
 * never read or run here. Undefined when this person may not see that version, or it could not be asked.
 */
export function versionPicture(
    id: string,
    version: number,
    chat: ArtifactChat | undefined,
    retryOffline = true
): Promise<ArtifactVersionPicture | undefined> {
    // Another tab can sign in as someone else: what one account was answered is never shown to the next
    const identity = localUserStore.getAuthToken() ?? "";
    const key = `${identity}|${id}|${version}|${chat?.kind ?? ""}|${chat?.ref ?? ""}`;
    const known = kept.get(key);
    if (known && Date.now() - known.at < PICTURE_KEPT_MS) return known.answer;
    const ask = () => fetchArtifactPicture(id, version, chat);
    const refused = (error: unknown) => error instanceof ArtifactRequestError && error.notAvailable;
    const answer = ask().catch(async (error: unknown) => {
        // Refused or gone: kept. Not reached: once more shortly, and asked again the next time after that.
        if (refused(error)) return undefined;
        if (!retryOffline) {
            kept.delete(key);
            throw error;
        }
        await new Promise<void>((done) => {
            setTimeout(done, PICTURE_RETRY_MS);
        });
        // Signed in as someone else while waiting: the second question would be theirs
        if ((localUserStore.getAuthToken() ?? "") !== identity) {
            kept.delete(key);
            return undefined;
        }
        return ask().catch((again: unknown) => {
            if (!refused(again)) kept.delete(key);
            return undefined;
        });
    });
    // Do not turn a pending or private picture into a five-minute shared result.
    void answer.then(
        (found) => {
            const src = found?.pictures?.card ?? found?.picture;
            if (found && (!src || src.startsWith("data:")) && kept.get(key)?.answer === answer) kept.delete(key);
        },
        () => undefined
    );
    kept.delete(key);
    if (kept.size >= PICTURES_KEPT) kept.delete(kept.keys().next().value as string);
    kept.set(key, { at: Date.now(), answer });
    return answer;
}

/** A picture or what is published changed: every card asks again. */
export function forgetVersionPictures(): void {
    kept.clear();
    picturesForgotten.update((times) => times + 1);
}
