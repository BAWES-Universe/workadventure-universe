<script lang="ts">
    import type { ChatMessageContent } from "../../Chat/Connection/ChatConnection";
    import { findEmojiNames } from "../../../common/CustomEmoji";
    import { universeEmojis } from "./customEmoji";
    import { emojiCards } from "./emojiCard";
    import { emojiPictureFor } from "./customEmojiHtml";

    /** Plain words of a message that are not drawn as formatted text: the words under a picture or a file. */
    export let content: ChatMessageContent;
    export let words: string;

    function pieces(text: string, pictureFor: (name: string) => string | undefined) {
        const drawn: { text: string; url?: string }[] = [];
        let kept = 0;
        for (const { name, start, end } of findEmojiNames(text, (candidate) => !!pictureFor(candidate))) {
            drawn.push({ text: text.slice(kept, start) }, { text: text.slice(start, end), url: pictureFor(name) });
            kept = end;
        }
        drawn.push({ text: text.slice(kept) });
        return drawn;
    }

    $: parts = pieces(words, emojiPictureFor(content, $universeEmojis));
</script>

<!-- One line on purpose: a line break here would be a space in the words -->
{#each parts as part, index (index)}{#if part.url}<!-- svelte-ignore a11y-no-noninteractive-element-to-interactive-role --><img
            use:emojiCards={content}
            class="custom-emoji"
            src={part.url}
            alt={part.text}
            title={part.text}
            tabindex="0"
            role="button"
        />{:else}{part.text}{/if}{/each}

<style>
    img {
        display: inline-block;
        width: 1.6em;
        height: 1.6em;
        object-fit: contain;
        vertical-align: -0.4em;
        cursor: pointer;
    }
</style>
