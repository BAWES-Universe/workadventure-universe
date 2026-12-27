<script lang="ts">
    import { readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import type { EmojiOrigin } from "../../../../../common/CustomEmoji";
    import LL from "../../../../../i18n/i18n-svelte";
    import { universeEmojis, whyNotHere } from "../../../../Components/EmojiPicker/customEmoji";
    import MessageText from "./MessageText.svelte";
    import { IconArrowForwardUp } from "@wa-icons";

    /**
     * What marks a forwarded message. `label`: the small "Forwarded" line above its content. `body`: the forwarded words in a
     * darker block, then the note the person wrote with it. The original writer is not named: only that it was forwarded.
     */
    export let forwarded: NonNullable<ChatMessageContent["forwarded"]>;
    export let part: "label" | "body";

    function textOf(body: string, emojis: Record<string, EmojiOrigin> = {}): Readable<ChatMessageContent> {
        // Forwarded words travel without pictures: a universe's own emoji is drawn where it is that universe's, else
        // it reads as its name
        return readable({
            body,
            url: undefined,
            urls: undefined,
            filename: undefined,
            fileNames: undefined,
            emoticons: Object.fromEntries(
                Object.entries(emojis).map(([name, origin]) => [name, { mxc: "", ...origin }])
            ),
        });
    }

    $: words = textOf(forwarded.words, forwarded.wordsEmojis);
    $: note = textOf(forwarded.note, forwarded.noteEmojis);

    // Emojis of another universe read as their names: say whose they are
    $: notHere = whyNotHere(Object.values({ ...forwarded.wordsEmojis, ...forwarded.noteEmojis }), $universeEmojis);
</script>

{#if part === "label"}
    <div class="fwd-label" data-testid="forwardedLabel">
        <IconArrowForwardUp font-size="14" aria-hidden="true" />
        <span>{$LL.chat.forward.label()}</span>
    </div>
{:else}
    {#if forwarded.words.trim() !== ""}
        <div class="fwd-words" data-testid="forwardedWords"><MessageText content={words} hasDepth={false} /></div>
    {/if}
    {#if forwarded.note.trim() !== ""}
        <div data-testid="forwardedNote"><MessageText content={note} hasDepth={false} /></div>
    {/if}
    {#if notHere?.why === "elsewhere"}
        <div class="fwd-from" data-testid="forwardedEmojiFrom">
            {notHere.universeName
                ? $LL.chat.emojiPicker.from.universe({ universe: notHere.universeName })
                : $LL.chat.emojiPicker.from.elsewhere()}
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
    .fwd-from {
        padding: 0 10px 4px;
        font-size: 11px;
        color: rgba(255, 255, 255, 0.6);
    }
    /* The copy: a darker block inside the bubble */
    .fwd-words {
        margin: 4px 6px;
        border-radius: 10px;
        background: rgba(0, 0, 0, 0.22);
        overflow-wrap: anywhere;
    }
</style>
