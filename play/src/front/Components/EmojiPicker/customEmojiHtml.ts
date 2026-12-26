// Draws ":name:" in a message's words as the emoji's picture, where the words are words: not in code, and not in a
// link's text. Given HTML that is already cleaned; the only elements added are pictures built here.

const NAME = /:([a-z0-9_]{2,32}):/g;
const LEFT_ALONE = "code, pre, a";

/** `pictureFor` gives the address to draw a name with, or undefined to leave the words as they are. */
export function drawCustomEmojis(html: string, pictureFor: (name: string) => string | undefined): string {
    if (!/:[a-z0-9_]{2,32}:/.test(html)) return html;
    // A template's content is inert: nothing in it loads or runs while it is read
    const template = document.createElement("template");
    template.innerHTML = html;
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);

    let drawn = false;
    for (const text of texts) {
        if (text.parentElement?.closest(LEFT_ALONE)) continue;
        const words = text.data;
        const pieces: (string | HTMLImageElement)[] = [];
        let kept = 0;
        NAME.lastIndex = 0;
        for (let match = NAME.exec(words); match; match = NAME.exec(words)) {
            const source = pictureFor(match[1]);
            if (!source) {
                // Its closing colon may open the next name (":nope:tea:")
                NAME.lastIndex = match.index + match[0].length - 1;
                continue;
            }
            const picture = document.createElement("img");
            picture.className = "custom-emoji";
            picture.setAttribute("src", source);
            picture.setAttribute("alt", match[0]);
            picture.setAttribute("title", match[0]);
            pieces.push(words.slice(kept, match.index), picture);
            kept = match.index + match[0].length;
        }
        if (pieces.length === 0) continue;
        pieces.push(words.slice(kept));
        text.replaceWith(...pieces);
        drawn = true;
    }
    return drawn ? template.innerHTML : html;
}
