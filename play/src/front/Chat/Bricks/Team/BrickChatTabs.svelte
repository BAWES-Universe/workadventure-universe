<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";

    /** "Just you" and "Team chat" under the header of a shared Brick's chats (step 2). */
    export let team: boolean;
    export let busy = false;
    export let onOwn: () => void;
    export let onTeam: () => void;

    $: t = $LL.chat.brick.team;
</script>

<div class="tabs" role="group" aria-label={t.whichChat()} data-testid="brickChatTabs">
    <button type="button" class:on={!team} aria-pressed={!team} data-testid="brickTabOwn" on:click={onOwn}
        >{t.justYou()}</button
    >
    <button
        type="button"
        class:on={team}
        aria-pressed={team}
        aria-busy={busy}
        data-testid="brickTabTeam"
        on:click={onTeam}>{t.teamChat()}</button
    >
</div>

<style>
    .tabs {
        display: flex;
        flex: none;
        gap: 4px;
        margin: 0 14px;
        padding: 3px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.07);
    }
    button {
        flex: 1;
        min-height: 44px;
        margin: 0;
        border: 0;
        border-radius: 11px;
        background: transparent;
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    }
    button.on {
        background: #5b36c9;
    }
    button[aria-busy="true"] {
        opacity: 0.6;
    }
</style>
