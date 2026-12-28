<script lang="ts">
    import { openModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import type { BrickHelped } from "./BrickSuggestion";
    import { myBricksByChatId } from "./MyBricksStore";
    import { openBrickPage } from "./Templates/OpenBrick";
    import BrickHelpedSheet from "./BrickHelpedSheet.svelte";

    /** Under the one message a sender hears when their suggestion is live (approved item 39): Try it, and What I helped with. */
    export let helped: BrickHelped;
    export let senderChatId: string | undefined;

    $: ownBrick = senderChatId ? $myBricksByChatId.get(senderChatId) : undefined;

    function tryIt() {
        if (helped.link) window.open(helped.link, "_blank", "noopener,noreferrer");
        else if (ownBrick) openBrickPage(ownBrick.id, { backToChat: true });
    }
</script>

<div class="bh" data-testid="brickHelpedRow">
    {#if helped.link || ownBrick}
        <PageButton tall go testId="brickHelpedTry" on:click={tryIt}>{$LL.chat.brick.suggestion.tryIt()}</PageButton>
    {/if}
    <PageButton tall testId="brickHelpedMine" on:click={() => openModal(BrickHelpedSheet)}
        >{$LL.chat.brick.suggestion.helped()}</PageButton
    >
</div>

<style>
    .bh {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-block: 0 8px;
        margin-inline: 52px 16px;
        max-width: 340px;
    }
    .bh > :global(*) {
        flex: 1;
    }
</style>
