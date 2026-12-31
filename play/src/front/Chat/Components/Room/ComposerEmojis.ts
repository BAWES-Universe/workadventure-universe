// The message box shows a universe's own emojis as their pictures. What it holds as words, what is kept as a draft and
// what is sent keep ":name:".

import { emojiPieces } from "../../../Components/EmojiPicker/customEmojiHtml";

// Set first on each picture, so that it comes first when the box's HTML is read
const PICTURE = "data-composer-emoji";
// With the space after it, where the box had to write that as "&nbsp;" only because it followed a picture
const PICTURE_HTML = /<img data-composer-emoji="([a-z0-9_]{2,32})"(?:[^>"]|"[^"]*")*>(&nbsp;(?=[^\s<&]))?/g;

/** The box's content as words: its HTML with each emoji picture back as ":name:". */
export function composerWords(box: HTMLElement): string {
    return box.innerHTML.replace(
        PICTURE_HTML,
        (_picture, name: string, space: string | undefined) => `:${name}:${space ? " " : ""}`
    );
}

function picture(typed: string, url: string): HTMLImageElement {
    const image = document.createElement("img");
    image.setAttribute(PICTURE, typed.slice(1, -1));
    image.setAttribute("src", url);
    image.setAttribute("alt", typed);
    image.setAttribute("title", typed);
    image.style.cssText = "display:inline-block;width:1.5em;height:1.5em;object-fit:contain;vertical-align:-0.35em";
    return image;
}

/**
 * Draws each ":name:" typed in the box as its picture. The cursor, and any range in `kept`, stay where they were among
 * the words.
 */
export function drawComposerEmojis(
    box: HTMLElement,
    pictureFor: (name: string) => string | undefined,
    kept: Range[] = []
): void {
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);

    for (const text of texts) {
        const pieces = emojiPieces(text.data, pictureFor);
        if (pieces.length === 1) continue;
        const parent = text.parentNode as Node;
        const index = Array.prototype.indexOf.call(parent.childNodes, text);

        // Where each piece starts in the text, and what stands for it in the box
        let at = 0;
        const placed = pieces.map(({ text: words, url }) => {
            const start = at;
            at += words.length;
            return { start, end: at, node: url ? picture(words, url) : document.createTextNode(words) };
        });
        // Where a cursor at `offset` of the old text stands now: never inside a picture
        const moved = (offset: number): [Node, number] => {
            for (const { start, end, node } of placed) {
                if (node instanceof Text && offset >= start && offset <= end) return [node, offset - start];
            }
            const after = placed.find(({ node, end }) => node instanceof Text && end >= offset) ?? placed.at(-1);
            return [after!.node, 0];
        };

        const selection = window.getSelection();
        const selected = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
        const ranges = selected && box.contains(selected.startContainer) ? [...kept, selected.cloneRange()] : kept;
        const boundary = (node: Node, offset: number): [Node, number] | undefined => {
            if (node === text) return moved(offset);
            // Just after the old text, as the box itself counts
            if (node === parent && offset === index + 1) return [parent, index + placed.length];
            return undefined;
        };
        const changes = ranges.map((range) => ({
            range,
            start: boundary(range.startContainer, range.startOffset),
            end: boundary(range.endContainer, range.endOffset),
        }));

        text.replaceWith(...placed.map(({ node }) => node));

        for (const { range, start, end } of changes) {
            if (end) range.setEnd(...end);
            if (start) range.setStart(...start);
        }
        const moving = changes.find(({ range }) => !kept.includes(range));
        if (moving && (moving.start || moving.end)) {
            selection!.removeAllRanges();
            selection!.addRange(moving.range);
        }
    }
}
