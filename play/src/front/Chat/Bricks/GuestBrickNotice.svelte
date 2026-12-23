<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import JoinLegal from "../../Components/Join/JoinLegal.svelte";

    /**
     * What a guest is told on the chat with Universe's Brick: that it is AI, who pays for it and what is kept. It stays
     * on screen while the chat is open. `legal` adds the room's terms and privacy links, for the first screen, which
     * comes before the screens that show them.
     */
    export let legal = false;
</script>

<div class="notice px-4 py-2 text-start text-xs leading-4" data-testid="guestBrickNotice">
    <p class="m-0 font-bold">{$LL.chat.brick.guest.aiNotice()}</p>
    <p class="m-0">{$LL.chat.brick.guest.keptNotice()}</p>
    {#if legal}
        <JoinLegal classList="notice-legal m-0" />
    {/if}
</div>

<style>
    .notice {
        color: rgba(255, 255, 255, 0.72);
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    .notice :global(.notice-legal) {
        font-size: inherit;
        line-height: inherit;
        color: inherit;
        text-align: start;
    }
    .notice :global(.notice-legal a) {
        color: inherit;
        text-decoration: underline;
    }
</style>
