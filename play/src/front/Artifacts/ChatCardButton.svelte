<script lang="ts">
    /** The look of an artifact's card in the chat (badge, name, one line), for anything that opens in the window. */
    export let badge: { label: string; color: string };
    export let title: string;
    export let sub: string;
    export let ariaLabel: string;
    export let open = false;
    export let disabled = false;
    export let testid: string;
</script>

<button type="button" class="artifact-card" class:open aria-label={ariaLabel} data-testid={testid} {disabled} on:click>
    <span class="badge" style:background={badge.color} aria-hidden="true">{badge.label}</span>
    <span class="text">
        <span class="name">{title}</span>
        <span class="sub">{sub}</span>
    </span>
</button>

<style>
    /* The same frame as a link's preview and the Visit card (game #1494): a bordered card inside the message, so it
       never reads as the message itself; soft violet when it is the one that is open. Its holder sets the width. */
    .artifact-card {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        min-width: 230px;
        min-height: 56px;
        box-sizing: border-box;
        margin: 0;
        padding: 8px 10px 8px 8px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        color: #fff;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .artifact-card:hover {
        background: rgba(255, 255, 255, 0.09);
    }
    .artifact-card:disabled {
        cursor: default;
    }
    .artifact-card:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    .artifact-card.open {
        outline: 2px solid rgba(167, 139, 250, 0.7);
        outline-offset: -2px;
        background: rgba(134, 41, 252, 0.14);
    }
    .badge {
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 8px;
        display: grid;
        place-items: center;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.04em;
        color: #fff;
    }
    .text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }
    .name {
        font-size: 14px;
        line-height: 20px;
        color: rgba(255, 255, 255, 0.9);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .sub {
        font-size: 12px;
        line-height: 16px;
        color: rgba(255, 255, 255, 0.6);
        margin-top: 2px;
    }
</style>
