<script lang="ts">
    import type { ChatMessageContent } from "../../Chat/Connection/ChatConnection";
    import { universeEmojis } from "./customEmoji";
    import { emojiCards } from "./emojiCard";
    import { emojiPictureFor, emojiPieces } from "./customEmojiHtml";

    /** Plain words of a message that are not drawn as formatted text: the words under a picture or a file. */
    export let content: ChatMessageContent;
    export let words: string;

    $: parts = emojiPieces(words, emojiPictureFor(content, $universeEmojis));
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
