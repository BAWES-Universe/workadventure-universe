<script lang="ts">
    import type { ChatMessageContent } from "../../Chat/Connection/ChatConnection";
    import { universeEmojis } from "./customEmoji";
    import { emojiPictureFor, emojiPieces } from "./customEmojiHtml";

    /**
     * A line of plain words with a universe's own emojis as their pictures, where the line is only read: a chat row, a
     * quote, a pinned line. `content` is the message the words are from; without it they are the person's own, here.
     */
    export let words: string;
    export let content: ChatMessageContent | undefined = undefined;

    const HERE = { universeEmoji: true } as ChatMessageContent;

    $: parts = emojiPieces(words, emojiPictureFor(content ?? HERE, $universeEmojis));
</script>

<!-- One line on purpose: a line break here would be a space in the words -->
{#each parts as part, index (index)}{#if part.url}<img
            src={part.url}
            alt={part.text}
            title={part.text}
        />{:else}{part.text}{/if}{/each}

<style>
    img {
        display: inline-block;
        width: 1.3em;
        height: 1.3em;
        object-fit: contain;
        vertical-align: -0.3em;
    }
</style>
