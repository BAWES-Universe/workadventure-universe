import { customEmojiFor, refreshUniverseEmojis } from "../../Components/EmojiPicker/customEmoji";

/**
 * Draws a universe's own emoji above an avatar. The picture's address comes from this universe's list, never from the
 * player who sent it; until the list has the name, the name shows.
 */
export function drawCustomEmote(into: HTMLElement, emote: string): void {
    const draw = () => {
        const emoji = customEmojiFor(emote);
        if (!emoji) return false;
        const picture = document.createElement("img");
        picture.src = emoji.url;
        picture.alt = emote;
        picture.style.cssText = "display:block;width:28px;height:28px;object-fit:contain";
        into.replaceChildren(picture);
        return true;
    };
    if (draw()) return;
    refreshUniverseEmojis()
        .then(draw)
        .catch((error) => console.warn(error));
}
