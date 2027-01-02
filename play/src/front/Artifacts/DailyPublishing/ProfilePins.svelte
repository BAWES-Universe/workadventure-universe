<script lang="ts">
    import type { Words } from "../../../i18n/dailyPublishing";
    import { brickCalled } from "../artifactCredit";
    import type { Item, Pin } from "./api";

    // Only supply pins returned by the current-access read. No private day or note is needed to draw a profile.
    export let pins: Pin[];
    export let words: Words;
    export let onOpen: (item: Item) => void;
    export let onEdit: ((item: Pin) => void) | undefined = undefined;
    export let onRemove: ((item: Pin) => void) | undefined = undefined;
    export let busy = false;
    // A maker's page knows the person who pinned it, not the Brick: the name is then theirs.
    export let byPerson = false;
</script>

{#if pins.length}
    <section aria-label={words.profilePins} class="pins">
        <strong>{words.profilePins}</strong>
        {#each pins as pin (pin.artifactId + ":" + pin.version)}
            <article>
                <button type="button" class="project" on:click={() => onOpen(pin)}>
                    <bdi>{pin.title}</bdi>
                    <small
                        ><bdi>{byPerson ? pin.makerName : brickCalled(pin.makerName)}</bdi> · {words.version}
                        {pin.version}</small
                    >
                </button>
                <p dir="auto">{pin.why}</p>
                {#if onEdit || onRemove}
                    <div class="tools">
                        {#if onEdit}
                            <button type="button" disabled={busy} on:click={() => onEdit?.(pin)}>{words.editPin}</button
                            >
                        {/if}
                        {#if onRemove}
                            <button type="button" disabled={busy} on:click={() => onRemove?.(pin)}>{words.unpin}</button
                            >
                        {/if}
                    </div>
                {/if}
            </article>
        {/each}
    </section>
{/if}

<style>
    .pins {
        display: grid;
        gap: 8px;
        font-size: 14px;
        overflow-wrap: anywhere;
        text-align: start;
    }
    article {
        border-inline-start: 3px solid #a78bfa;
        padding-inline: 12px 4px;
        background: #ffffff08;
    }
    .project {
        display: grid;
        text-align: start;
        gap: 4px;
        width: 100%;
        font-weight: 600;
        padding: 8px 0;
        color: #fff;
    }
    small {
        color: #c9c4dc;
        font-weight: 400;
    }
    p {
        white-space: pre-wrap;
        margin: 0 0 6px;
        color: #ede9fe;
    }
    .tools {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
    }
    button {
        min-height: 44px;
        background: transparent;
        padding: 0;
        border: 0;
        font: inherit;
        color: #c4b5fd;
        cursor: pointer;
    }
    button:focus-visible {
        outline: 2px solid #c4b5fd;
    }
    button:disabled {
        opacity: 0.55;
        cursor: default;
    }
</style>
