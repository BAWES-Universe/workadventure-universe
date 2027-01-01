import type { ArtifactChat } from "./ArtifactApi";
import { artifactIdOfLink } from "./artifactLinkCard";
import { openArtifactFromLink } from "./openArtifact";

/**
 * A link to an artifact's share address, `<Orbit>/a/<id>`, on an object (game #1737) or in a chat's words. That page is
 * never framed, so the tap opens the game's own artifact window instead, the one its card in chat opens, at once. A chat
 * link names its chat, so what can be opened from that chat opens. The window
 * asks the game's server, which lets this person open it or not with the same rules as a link pasted in chat. False
 * when the link is not an artifact's share address.
 */
export function openArtifactLink(link: string, title: string, chat?: ArtifactChat): boolean {
    const id = artifactIdOfLink(link);
    if (!id) return false;
    openArtifactFromLink(id, title, chat);
    return true;
}
