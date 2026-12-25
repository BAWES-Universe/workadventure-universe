<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { openArtifactFromLink } from "../../Artifacts/openArtifact";
    import type { VisitorCard } from "./BrickCardInfo";
    import { IconChevronRight, IconFileText, IconMusic, IconPhoto, IconSparkles } from "@wa-icons";

    /** What a visiting Brick's card adds under its line: the first thing to try and its best work. */
    export let card: VisitorCard;
    /** Opens the chat with these words ready. None when this person may not message it. */
    export let onTry: ((words: string) => void) | undefined = undefined;
    export let onOpened: () => void = () => {};

    const icon = (kind: string) => (kind === "app" ? IconMusic : kind === "svg" ? IconPhoto : IconFileText);

    function open(id: string, title: string) {
        openArtifactFromLink(id, title);
        onOpened();
    }
</script>

{#if card.tryFirst && onTry}
    <button type="button" class="try" data-testid="cardTry" on:click={() => onTry?.(card.tryFirst ?? "")}>
        <IconSparkles font-size="20" />
        <span class="tx">
            <span class="cap">{$LL.chat.brick.card.tryFirst()}</span>
            <span class="words" dir="auto">“{card.tryFirst}”</span>
        </span>
        <span class="go"><IconChevronRight font-size="18" /></span>
    </button>
{/if}
{#if card.work.length > 0}
    <p class="best">{$LL.chat.brick.card.best()}</p>
    <div class="work">
        {#each card.work as piece (piece.id)}
            <button type="button" class="piece" data-testid="cardWork" on:click={() => open(piece.id, piece.title)}>
                <span class="tile"><svelte:component this={icon(piece.kind)} font-size="24" /></span>
                <span class="name" dir="auto">{piece.title}</span>
            </button>
        {/each}
    </div>
{/if}

<style>
    button {
        border: 0;
        font: inherit;
        color: #fff;
        cursor: pointer;
    }
    button:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .try {
        display: flex;
        align-items: center;
        gap: 12px;
        box-sizing: border-box;
        width: calc(100% - 36px);
        margin: 0 18px 12px;
        padding: 10px 12px;
        border-radius: 14px;
        background: rgba(134, 41, 252, 0.18);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.45);
        text-align: start;
    }
    .tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .cap,
    .best {
        font-size: 13px;
        color: rgb(255 255 255 / 0.62);
    }
    .words {
        overflow-wrap: anywhere;
        font-size: 15px;
        font-weight: 650;
    }
    :global([dir="rtl"]) .go {
        transform: scaleX(-1);
    }
    .best {
        margin: 0 18px 6px;
    }
    .work {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
        margin: 0 18px 12px;
    }
    .piece {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 0;
        background: transparent;
    }
    .tile {
        display: grid;
        place-items: center;
        aspect-ratio: 16 / 10;
        border-radius: 12px;
        background: linear-gradient(135deg, rgba(134, 41, 252, 0.45), rgba(65, 86, 246, 0.35));
    }
    .name {
        overflow: hidden;
        font-size: 13px;
        font-weight: 600;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
</style>
