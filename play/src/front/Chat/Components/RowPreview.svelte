<script lang="ts">
    /**
     * A chat row's one line: who wrote, then their words. The words read in their own direction, so an English message
     * keeps its full stop at the end in an Arabic list, and is cut at its end when it is too long (and the reverse).
     * The parent is the flex box, so nothing may come between the two tags: tests read the line as one string.
     * `content` is the message the words are from, for its custom emojis.
     */
    import EmojiText from "../../Components/EmojiPicker/EmojiText.svelte";
    import type { ChatMessageContent } from "../Connection/ChatConnection";

    export let lead = "";
    export let words: string;
    export let content: ChatMessageContent | undefined = undefined;
</script>

{#if lead}<span class="lead">{lead}</span>{/if}<bdi class="truncate min-w-0" dir="auto"
    ><EmojiText {words} {content} /></bdi
>

<style>
    .lead {
        flex-shrink: 0;
        max-width: 60%;
        overflow: hidden;
        text-overflow: ellipsis;
        /* Keeps the space after the colon. */
        white-space: pre;
    }
</style>
