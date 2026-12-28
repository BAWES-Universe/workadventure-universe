import { customEmojiFor } from "../../Components/EmojiPicker/customEmoji";
import { drawPictures } from "../../Components/EmojiPicker/customEmojiHtml";

/** The universe's own emojis in what someone says or thinks above their avatar, as their pictures. */
export function drawSaidEmojis(into: HTMLElement): void {
    drawPictures(into, (name) => customEmojiFor(`:${name}:`)?.url, false);
    // Of a fixed size from the start: the bubbles are stacked by their height before the pictures have loaded
    for (const picture of into.querySelectorAll("img")) {
        picture.style.cssText =
            "display:inline-block;width:1.6em;height:1.6em;object-fit:contain;vertical-align:-0.4em";
    }
}
