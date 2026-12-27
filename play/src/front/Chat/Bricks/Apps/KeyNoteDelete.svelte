<script lang="ts">
    import { readable } from "svelte/store";
    import LL from "../../../../i18n/i18n-svelte";
    import type { ChatMessage } from "../../Connection/ChatConnection";

    /**
     * Under a Brick's line about a key said in a voice message (game #2044): its sender takes the message out of the chat for
     * everyone, the sound and its words. Nobody else sees the button.
     */
    export let note: ChatMessage;

    $: isDeleted = note.isDeleted;
    // A deletion on its way, or one that failed, is shown on the message itself
    $: deleteState = note.deleteState ?? readable(undefined);
    // The file goes first, which takes a moment: one tap is enough
    let tapped = false;

    function deleteForEveryone() {
        tapped = true;
        if (note.removeWithFile) note.removeWithFile();
        else note.remove();
    }
</script>

{#if note.isMyMessage && !$isDeleted && $deleteState?.kind !== "deleting"}
    <button
        type="button"
        class="kn"
        data-testid="keyNoteDelete"
        disabled={tapped && $deleteState === undefined}
        on:click={deleteForEveryone}>{$LL.chat.brick.apps.keyDeleteForEveryone()}</button
    >
{/if}

<style>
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
