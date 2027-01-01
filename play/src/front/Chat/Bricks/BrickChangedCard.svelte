<script lang="ts">
    import { onMount } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import type { BrickChange } from "../../external-modules/bots/types";
    import { DEFAULT_BRICK_LOOK, type BrickCard, type BrickChanged } from "./Brick";
    import { changeMyBrick, loadMyBricksAfterPending, myBricksStore } from "./MyBricksStore";
    import { addedWords, cardState, changeTo } from "./BrickChangedState";
    import BrickPicture from "./BrickPicture.svelte";

    /**
     * Under an answer in which a Brick changed itself because its owner asked: what changed, as it was and as it is, with Undo.
     * Undo saves the old values the way its page would, and is offered only while the Brick is still as this card left it, so it
     * never puts back over something changed since. Drawn only for the person's own Brick.
     */
    export let changed: BrickChanged;
    export let deleted: Readable<boolean> = readable(false);
    export let edited: Readable<boolean> = readable(false);

    let instructions: string | undefined;
    let busy = false;
    let failed = false;
    let reads = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;

    $: card = !$deleted && !$edited ? $myBricksStore?.find((brick) => brick.id === changed.botId) : undefined;
    $: words = changed.personality && !("long" in changed.personality) ? changed.personality : undefined;
    // Read again whenever the person's Bricks are (another card's change, the Brick's page): an older card stops offering Undo
    $: refresh(card, !!words);

    function refresh(mine: BrickCard | undefined, needsWords: boolean) {
        ++reads;
        clearTimeout(retry);
        instructions = undefined;
        if (mine && needsWords) void read(mine);
    }
    $: state = card && (!words || instructions !== undefined) ? cardState(changed, card, instructions) : undefined;

    async function read(mine: BrickCard, tries = 3): Promise<void> {
        const asked = ++reads;
        clearTimeout(retry);
        try {
            const now = (await botApiService.getBot(mine.id)).chatInstructions;
            if (asked === reads && (typeof now === "string" || now === null)) instructions = now ?? "";
        } catch {
            console.warn("Could not read a changed Brick");
            if (asked === reads && tries > 1) readLater(mine, tries - 1);
        }
    }

    function readLater(mine: BrickCard, tries: number): void {
        retry = setTimeout(() => void read(mine, tries), 3000);
    }

    onMount(() => {
        loadMyBricksAfterPending().catch((error: unknown) => console.warn("Could not read your Bricks", error));
        return () => {
            ++reads;
            clearTimeout(retry);
        };
    });

    function put(change: BrickChange): void {
        if (busy || !card) return;
        busy = true;
        failed = false;
        void save(change);
    }

    async function save(change: BrickChange): Promise<void> {
        try {
            if (await changeMyBrick(changed.botId, change)) {
                if (change.chatInstructions !== undefined) instructions = change.chatInstructions ?? "";
            } else {
                failed = true;
                // Refused: most often it changed since, so what is offered is worked out again
                await loadMyBricksAfterPending();
                if (card && words) await read(card);
            }
        } catch {
            failed = true;
        } finally {
            busy = false;
        }
    }
</script>

{#if card}
    <section class="bcc" data-testid="brickChangedCard">
        <span class="bcc-eye" class:bcc-undone={state === "undone"}
            >{state === "undone" ? $LL.chat.brick.changed.undone() : $LL.chat.brick.changed.done()}</span
        >
        <b class="bcc-title">{state === "undone" ? $LL.chat.brick.changed.back() : $LL.chat.brick.changed.title()}</b>
        {#if state !== "undone"}
            <dl class="bcc-rows">
                {#if changed.name}
                    <dt>{$LL.chat.brick.changed.name()}</dt>
                    <dd data-testid="brickChangedName">
                        <span class="bcc-was" dir="auto">{changed.name.before}</span>
                        <span class="bcc-arrow" aria-hidden="true">→</span>
                        <b dir="auto">{changed.name.after}</b>
                    </dd>
                {/if}
                {#if changed.look}
                    <dt>{$LL.chat.brick.changed.look()}</dt>
                    <dd data-testid="brickChangedLook">
                        <BrickPicture look={changed.look.before ?? DEFAULT_BRICK_LOOK} size={32} />
                        <span class="bcc-arrow" aria-hidden="true">→</span>
                        <BrickPicture look={changed.look.after} size={32} />
                    </dd>
                {/if}
                {#if changed.personality}
                    <dt>{$LL.chat.brick.changed.personality()}</dt>
                    <dd data-testid="brickChangedPersonality">
                        {#if words}
                            <b class="bcc-words" dir="auto">{addedWords(words)}</b>
                        {:else}
                            <b>{$LL.chat.brick.changed.seeOnPage()}</b>
                        {/if}
                    </dd>
                {/if}
            </dl>
        {/if}
        {#if state === "done" || state === "undone"}
            <button
                type="button"
                class="bcc-go"
                disabled={busy}
                aria-busy={busy}
                data-testid={state === "done" ? "brickChangedUndo" : "brickChangedAgain"}
                on:click={() => put(changeTo(changed, state === "done" ? "before" : "after"))}
                >{state === "done" ? $LL.chat.brick.changed.undo() : $LL.chat.brick.changed.again()}</button
            >
        {/if}
        {#if failed}
            <p class="bcc-failed" role="alert">{$LL.chat.brick.changed.failed()}</p>
        {/if}
    </section>
{/if}

<style>
    /* Under the answer, in line with its words */
    .bcc {
        display: grid;
        gap: 4px;
        max-width: 420px;
        margin: 4px 16px 10px 52px;
        padding: 14px;
        border: 1px solid rgba(167, 139, 250, 0.45);
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.05);
        color: #fff;
    }
    :global([dir="rtl"]) .bcc {
        margin: 4px 52px 10px 16px;
    }
    .bcc-eye {
        font-size: 12px;
        font-weight: 700;
        color: #c4b5fd;
    }
    .bcc-undone {
        color: #86efac;
    }
    .bcc-title {
        font-size: 16px;
    }
    .bcc-rows {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 10px 16px;
        align-items: center;
        margin: 8px 0 0;
        padding: 12px 14px;
        border-radius: 14px;
        background: rgba(0, 0, 0, 0.35);
        font-size: 13px;
    }
    dt {
        opacity: 0.65;
    }
    dd {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin: 0;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .bcc-was {
        opacity: 0.65;
    }
    .bcc-arrow {
        color: #c4b5fd;
    }
    :global([dir="rtl"]) .bcc-arrow {
        transform: scaleX(-1);
    }
    .bcc-words {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 3;
        line-clamp: 3;
        overflow: hidden;
        white-space: pre-line;
    }
    .bcc-go {
        min-height: 40px;
        margin: 8px 0 0;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.14);
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .bcc-go:disabled {
        opacity: 0.6;
    }
    @media (hover: hover) {
        .bcc-go:hover:enabled {
            background: rgba(255, 255, 255, 0.2);
        }
    }
    .bcc-go:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    @media (pointer: coarse) {
        .bcc-go {
            min-height: 44px;
        }
    }
    .bcc-failed {
        margin: 4px 0 0;
        font-size: 12px;
        color: #fca5a5;
    }
</style>
