<script lang="ts">
    import TopRowAvatar from "../Chat/Components/TopRow/TopRowAvatar.svelte";
    import Avatar from "../Chat/Components/Avatar.svelte";
    import type { PersonColourOf } from "../Chat/Stores/ChatUserWokaStore";
    import type { SendRow } from "./sendToRows";
    import { IconCheck } from "@wa-icons";

    /**
     * One chat in the list "Send to…" and Forward choose from: its picture, its name and a line under it. With `selected`, it ends
     * in a round tick box (Forward picks several chats); without, a tap chooses it.
     */
    export let row: SendRow;
    export let colourOf: PersonColourOf;
    /** The line under the name; the row's own line (which follows the chat as it changes) unless one is given. */
    export let sub: string | undefined = undefined;
    $: shownSub = sub ?? row.sub;
    /** Set for a list of several choices: whether this chat is ticked. */
    export let selected: boolean | undefined = undefined;
    /** A chat that cannot be chosen (and the line under it says why). */
    export let disabled = false;
    export let onClick: () => void;
</script>

<button
    type="button"
    class="st-row"
    class:ticked={selected === true}
    role={selected === undefined ? undefined : "checkbox"}
    aria-checked={selected === undefined ? undefined : selected}
    aria-disabled={disabled}
    data-testid="sendToRow"
    on:click={() => !disabled && onClick()}
>
    {#if row.group === "chat" && row.entry.room.type !== "direct" && !row.picture}
        <Avatar pictureStore={row.entry.room.pictureStore} fallbackName={row.title} size="lg" />
    {:else}
        <TopRowAvatar
            pictureStore={row.picture ?? row.entry.room.pictureStore}
            name={row.title}
            color={colourOf(row.partnerId, row.title)}
            size="lg"
            ring={false}
        />
    {/if}
    <span class="st-name" class:off={disabled}>
        <b>{row.title}</b>
        {#if shownSub}<small>{shownSub}</small>{/if}
    </span>
    {#if selected !== undefined}
        <span class="st-tick" class:on={selected} aria-hidden="true"
            >{#if selected}<IconCheck font-size="16" />{/if}</span
        >
    {/if}
</button>

<style>
    .st-row {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 56px;
        padding: 8px;
        border: 0;
        border-radius: 12px;
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .st-row[aria-disabled="true"] {
        cursor: default;
    }
    .st-row:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    @media (hover: hover) {
        .st-row:not([aria-disabled="true"]):hover {
            background: rgba(255, 255, 255, 0.08);
        }
    }
    .st-name {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .st-name.off {
        opacity: 0.55;
    }
    .st-name b {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 15px;
    }
    .st-name small {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.6);
    }
    .st-tick {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border: 2px solid rgba(255, 255, 255, 0.3);
        border-radius: 999px;
        color: #fff;
    }
    .st-tick.on {
        border-color: transparent;
        background: #8b5cf6;
    }
</style>
