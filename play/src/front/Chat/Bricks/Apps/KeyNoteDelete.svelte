<script lang="ts">
    import { readable } from "svelte/store";
    import LL from "../../../../i18n/i18n-svelte";
    import type { ChatMessage } from "../../Connection/ChatConnection";
    import { removalStateOf } from "./KeyNoteRemovals";

    /**
     * Under a Brick's line about a key said in a voice message (game #2044): its sender takes the message out of the chat for
     * everyone, the sound and its words. Nobody else sees the button. It says so while the sound is still being removed, and
     * when it could not be.
     */
    export let note: ChatMessage;

    $: isDeleted = note.isDeleted;
    // A deletion of the message on its way, or one that failed, is shown on the message itself
    $: deleteState = note.deleteState ?? readable(undefined);
    $: removal = removalStateOf(note.id);

    function deleteForEveryone() {
        if (note.removeWithFile) note.removeWithFile();
        else note.remove();
    }
</script>

{#if note.isMyMessage}
    {#if $removal === "removing"}
        <p class="kn-line" role="status" data-testid="keyNoteRemoving">{$LL.chat.deleting()}</p>
    {:else}
        {#if $removal === "failed"}
            <p class="kn-line" role="status" data-testid="keyNoteRemoveFailed">{$LL.chat.brick.files.deleteFailed()}</p>
        {:else if $removal === "left"}
            <p class="kn-line" role="status" data-testid="keyNoteRemoveLeft">{$LL.chat.deleteFailed()}</p>
        {/if}
        {#if $removal === "failed" || (!$isDeleted && $deleteState?.kind !== "deleting")}
            <button type="button" class="kn" data-testid="keyNoteDelete" on:click={deleteForEveryone}
                >{$LL.chat.brick.apps.keyDeleteForEveryone()}</button
            >
        {/if}
    {/if}
{/if}

<style>
    .kn-line {
        margin: 4px 16px 4px;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.7);
    }
    .kn {
        display: block;
        width: calc(100% - 32px);
        margin: 4px 16px 8px;
        padding: 8px 18px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.1);
        font: inherit;
        font-size: 13px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
</style>
