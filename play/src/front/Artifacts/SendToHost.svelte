<script lang="ts">
    import { closeForward, forwardRequest } from "../Chat/Forward/forwardStore";
    import ForwardSheet from "../Chat/Forward/ForwardSheet.svelte";
    import { closeSendTo, sendToRequest } from "./sendToStore";
    import SendToSheet from "./SendToSheet.svelte";

    /**
     * Draws the "Send to…" sheet when a document or the file viewer asks for it, and the Forward sheet when a message in a chat does.
     * Mounted once, with the game's own toasts, so each sheet is the same wherever it was asked from. A new request starts it afresh.
     */
</script>

{#if $sendToRequest}
    {#key $sendToRequest}
        <SendToSheet request={$sendToRequest} onClose={closeSendTo} />
    {/key}
{/if}

{#if $forwardRequest}
    {#key $forwardRequest}
        <ForwardSheet request={$forwardRequest} onClose={closeForward} />
    {/key}
{/if}
