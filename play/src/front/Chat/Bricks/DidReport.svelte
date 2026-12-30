<script lang="ts">
    import { setContext } from "svelte";
    import { readable } from "svelte/store";
    import MessageText from "../Components/Room/Message/MessageText.svelte";
    import { MESSAGE_SENDER_CONTEXT, type MessageSenderInfo } from "../Components/Room/Message/messageSenderContext";

    /**
     * A run's report, drawn the way the same words are drawn in the Brick's chat: markdown, links that open as chat
     * links do, and nothing that asks an outside site for anything on its own.
     */
    export let body: string;
    export let name: string;

    setContext<MessageSenderInfo>(MESSAGE_SENDER_CONTEXT, { name, isMine: false, brickDirect: true });
    const content = readable({
        body,
        url: undefined,
        urls: undefined,
        filename: undefined,
        fileNames: undefined,
    });
</script>

<div class="report" dir="auto">
    <MessageText {content} hasDepth={false} />
</div>

<style>
    .report {
        font-size: 14px;
        line-height: 1.5;
        overflow-wrap: anywhere;
        text-align: start;
    }
    .report :global(.message-bubble) {
        padding: 0 !important;
    }
    .report :global(p),
    .report :global(ul),
    .report :global(ol) {
        margin-block: 0 10px !important;
    }
    .report :global(ul),
    .report :global(ol) {
        padding-inline-start: 20px;
    }
    .report :global(ul) {
        list-style: disc;
    }
    .report :global(ol) {
        list-style: decimal;
    }
    .report :global(h1),
    .report :global(h2),
    .report :global(h3),
    .report :global(h4) {
        font-size: 15px;
        font-weight: 700;
        margin-block: 16px 8px;
        text-transform: none;
    }
</style>
