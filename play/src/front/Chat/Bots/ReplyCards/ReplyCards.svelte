<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { derived, type Readable } from "svelte/store";
    import type { ParsedSegment } from "@workadventure/shared-utils/src/ReplyCards";
    import type { ChatMessageContent } from "../../Connection/ChatConnection";
    import MessageText from "../../Components/Room/Message/MessageText.svelte";
    import ShortlistCard from "./ShortlistCard.svelte";

    /** The reply in order: its words, and its cards where they belong. Put together, the words and the cards' plain text are the message's body. */
    export let segments: ParsedSegment[];
    export let content: Readable<ChatMessageContent>;
    export let botName: string;
    export let stale = false;
    /** The message these cards are in. */
    export let messageId: string | undefined = undefined;
    export let hasDepth = false as const;

    const dispatch = createEventDispatcher<{ updateMessageBody: void }>();

    // Each piece of words is drawn exactly as a message's words are, on its own piece of the body
    $: pieces = segments.map((segment) => ({
        segment,
        words: derived(content, (value): ChatMessageContent => ({ ...value, body: segment.text })),
    }));
</script>

{#each pieces as piece, index (index)}
    {#if piece.segment.card?.kind === "shortlist"}
        <ShortlistCard card={piece.segment.card} {botName} {stale} {messageId} cardIndex={index} />
    {:else if piece.segment.text.trim() !== ""}
        <!-- Words, or a card this game does not draw yet: its plain text says all of it -->
        <MessageText content={piece.words} {hasDepth} on:updateMessageBody={() => dispatch("updateMessageBody")} />
    {/if}
{/each}
