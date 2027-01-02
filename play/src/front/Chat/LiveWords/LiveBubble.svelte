<script lang="ts">
    import { setContext } from "svelte";
    import { writable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import type { ChatMessageContent } from "../Connection/ChatConnection";
    import MessageText from "../Components/Room/Message/MessageText.svelte";
    import { MESSAGE_SENDER_CONTEXT } from "../Components/Room/Message/messageSenderContext";
    import { chatTime } from "../Components/Room/MessageTime";
    import TopRowAvatar from "../Components/TopRow/TopRowAvatar.svelte";
    import LL from "../../../i18n/i18n-svelte";
    import type { Draft } from "./liveWords";

    export let draft: Draft;
    export let name: string;
    export let picture: Readable<string | undefined>;
    export let locale: string;

    // Use the same renderer, in Brick mode, without link previews, gestures or message actions.
    setContext(MESSAGE_SENDER_CONTEXT, { name, isMine: false, brickDirect: true });
    const content = writable<ChatMessageContent>();
    $: content.set({ body: draft.body, url: undefined, urls: undefined, filename: undefined, fileNames: undefined });
</script>

<div class="preview ps-3" data-testid="liveWords" data-reply-id={draft.replyId}>
    <div class="face">
        <TopRowAvatar pictureStore={picture} {name} size="xs" ring={false} />
    </div>
    <div class="label">
        <strong>{name}</strong>
        <time datetime={draft.started.toISOString()}>{chatTime(draft.started, locale)}</time>
    </div>
    <div class="words bg-contrast rounded-md" class:writing={draft.state === "writing"} inert>
        <MessageText {content} hasDepth={false} />
    </div>
    {#if draft.state === "stopped"}
        <div class="stopped" data-testid="liveWordsStopped">
            <span aria-hidden="true">■</span>
            {$LL.chat.botSteps.stopped()}
        </div>
    {/if}
    <span class="sr-only" dir="auto" aria-live="polite" aria-busy={draft.state === "writing"}>{draft.body}</span>
</div>

<style>
    .preview {
        max-width: calc(100% - 50px);
        display: grid;
        grid-template-columns: auto auto 1fr;
        grid-template-areas: "face label label" "face words ." ". stopped .";
    }
    .face {
        grid-area: face;
    }
    .label {
        grid-area: label;
        padding: 0 2px 3px;
        line-height: 18px;
        display: flex;
        align-items: baseline;
        gap: 6px;
        min-width: 0;
    }
    strong {
        font-size: 13px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    time {
        font-size: 11px;
        color: rgb(255 255 255 / 0.6);
    }
    .words {
        grid-area: words;
        min-width: 180px;
        overflow-wrap: anywhere;
    }
    .stopped {
        grid-area: stopped;
        padding: 2px 2px 0;
        font-size: 11px;
        color: rgb(255 255 255 / 0.6);
    }
    .writing :global(.message-body > :last-child::after),
    .writing :global(.message-body > :is(ul, ol):last-child > li:last-child::after) {
        content: "";
        display: inline-block;
        height: 1em;
        width: 0;
        box-shadow: 2px 0 0 1px #c4b5fd;
        vertical-align: text-bottom;
    }
    .writing :global(.message-body > :is(ul, ol, table, pre):last-child::after) {
        display: none;
    }
</style>
