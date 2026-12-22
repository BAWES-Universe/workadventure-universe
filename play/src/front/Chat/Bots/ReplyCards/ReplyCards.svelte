<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { derived, type Readable } from "svelte/store";
    import type { ParsedSegment } from "@workadventure/shared-utils/src/ReplyCards";
    import type { ChatMessageContent } from "../../Connection/ChatConnection";
    import MessageText from "../../Components/Room/Message/MessageText.svelte";
    import ShortlistCard from "./ShortlistCard.svelte";
    import CompareCard from "./CompareCard.svelte";
    import StepsCard from "./StepsCard.svelte";
    import FactsCard from "./FactsCard.svelte";
    import ColoursCard from "./ColoursCard.svelte";
    import { messageCardTaps, type MessageCardTaps } from "./cardTaps";

    /** The reply in order: its words, and its cards where they belong. Put together, the words and the cards' plain text are the message's body. */
    export let segments: ParsedSegment[];
    export let content: Readable<ChatMessageContent>;
    export let botName: string;
    export let stale = false;
    /** The message these cards are in. */
    export let messageId: string | undefined = undefined;
    export let hasDepth = false as const;
    /** What the cards' buttons did: the message keeps it, so drawing the reply again (as text and back) loses nothing. */
    export let taps: MessageCardTaps = messageCardTaps();

    const dispatch = createEventDispatcher<{ updateMessageBody: void }>();

    // Each piece of words is drawn exactly as a message's words are, on its own piece of the body
    $: pieces = segments.map((segment) => ({
        segment,
        words: derived(content, (value): ChatMessageContent => ({ ...value, body: segment.text })),
    }));
</script>

{#each pieces as piece, index (index)}
    {#if piece.segment.card?.kind === "shortlist"}
        <ShortlistCard card={piece.segment.card} {botName} {stale} {messageId} cardIndex={index} {taps} />
    {:else if piece.segment.card?.kind === "compare"}
        <CompareCard card={piece.segment.card} {botName} {stale} {messageId} cardIndex={index} {taps} />
    {:else if piece.segment.card?.kind === "steps"}
        <StepsCard card={piece.segment.card} {stale} />
    {:else if piece.segment.card?.kind === "facts"}
        <FactsCard card={piece.segment.card} {stale} />
    {:else if piece.segment.card?.kind === "colours"}
        <ColoursCard card={piece.segment.card} {stale} />
    {:else if piece.segment.text.trim() !== ""}
        <!-- Words, or a card this game does not draw yet: its plain text says all of it -->
        <MessageText content={piece.words} {hasDepth} on:updateMessageBody={() => dispatch("updateMessageBody")} />
    {/if}
{/each}
