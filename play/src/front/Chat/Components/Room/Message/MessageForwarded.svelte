<script lang="ts">
    import { readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import LL from "../../../../../i18n/i18n-svelte";
    import LinkPreview from "../../../LinkPreview/LinkPreview.svelte";
    import { bodyShownWithCard, previewedLinkOf } from "../../../LinkPreview/ChatLinkKind";
    import MessageText from "./MessageText.svelte";
    import { IconArrowForwardUp } from "@wa-icons";

    /**
     * What marks a forwarded message. `label`: the small "Forwarded" line above its content. `body`: the forwarded words in a
     * darker block, then the note the person wrote with it. The original writer is not named: only that it was forwarded.
     */
    export let forwarded: { note: string; words: string };
    export let part: "label" | "body";
    /** A message of words: its first link gets its card, as in a message typed here. */
    export let linkCards = false;
    export let mine = false;
    export let brick = false;
    /** Who forwarded it: an artifact's card shows no picture for someone who is blocked. */
    export let senderUuid: string | undefined = undefined;

    function textOf(body: string): Readable<ChatMessageContent> {
        return readable({ body, url: undefined, urls: undefined, filename: undefined, fileNames: undefined });
    }

    // One card a message: the forwarded words' first link, or else the note's.
    $: wordsLink = linkCards ? previewedLinkOf(forwarded.words) : undefined;
    $: noteLink = linkCards && !wordsLink ? previewedLinkOf(forwarded.note) : undefined;

    /** The link whose artifact card shows. */
    let carded: string | undefined;

    // A forwarded artifact is only its link: once its card shows, the card is the copy and the long address is not
    // written over it. A video or app link that ends the words is left to its card, as in any message.
    function shown(text: string, link: string | undefined, cardedLink: string | undefined): string {
        if (!link) return text;
        if (link === cardedLink && text.trim() === link) return "";
        return bodyShownWithCard(text);
    }

    $: wordsShown = shown(forwarded.words, wordsLink, carded);
    $: noteShown = shown(forwarded.note, noteLink, carded);
    $: words = textOf(wordsShown);
    $: note = textOf(noteShown);
</script>

{#if part === "label"}
    <div class="fwd-label" data-testid="forwardedLabel">
        <IconArrowForwardUp font-size="14" aria-hidden="true" />
        <span>{$LL.chat.forward.label()}</span>
    </div>
{:else}
    {#if forwarded.words.trim() !== ""}
        <div class="fwd-words" data-testid="forwardedWords">
            {#if wordsShown.trim() !== ""}
                <MessageText content={words} hasDepth={false} />
            {/if}
            {#if wordsLink}
                <LinkPreview
                    body={forwarded.words}
                    {mine}
                    {brick}
                    {senderUuid}
                    alone={wordsShown.trim() === ""}
                    linkHidden={wordsShown !== forwarded.words}
                    on:artifactCard={(event) => (carded = event.detail.url)}
                />
            {/if}
        </div>
    {/if}
    {#if forwarded.note.trim() !== ""}
        <div data-testid="forwardedNote">
            {#if noteShown.trim() !== ""}
                <MessageText content={note} hasDepth={false} />
            {/if}
            {#if noteLink}
                <LinkPreview
                    body={forwarded.note}
                    {mine}
                    {brick}
                    {senderUuid}
                    alone={noteShown.trim() === ""}
                    linkHidden={noteShown !== forwarded.note}
                    on:artifactCard={(event) => (carded = event.detail.url)}
                />
            {/if}
        </div>
    {/if}
{/if}

<style>
    .fwd-label {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 6px 8px 0;
        font-size: 12px;
        font-style: italic;
        color: rgba(255, 255, 255, 0.7);
    }
    /* The copy: a darker block inside the bubble */
    .fwd-words {
        margin: 4px 6px;
        border-radius: 10px;
        background: rgba(0, 0, 0, 0.22);
        overflow-wrap: anywhere;
        /* A card's margins stay inside the block */
        display: flow-root;
    }
</style>
