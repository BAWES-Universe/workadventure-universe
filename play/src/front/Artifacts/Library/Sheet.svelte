<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import { overWindow } from "./portal";

    export let title: string;
    export let rtl = false;
    const dispatch = createEventDispatcher<{ close: undefined }>();
    let box: HTMLElement;
    let before: Element | null = null;
    onMount(() => {
        before = document.activeElement;
        // The safe choice comes first among a sheet's buttons, so it is the one that gets the keyboard
        box.querySelector<HTMLElement>(".acts button, button, input")?.focus();
        return () => {
            if (before instanceof HTMLElement && before.isConnected) before.focus();
        };
    });
    function keys(event: KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        dispatch("close");
    }
</script>

<div class="over ph-no-capture" use:overWindow dir={rtl ? "rtl" : "ltr"} data-library-sheet>
    <button type="button" class="scrim" tabindex="-1" aria-hidden="true" on:click={() => dispatch("close")} />
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <div class="sheet" role="dialog" aria-label={title} bind:this={box} on:keydown={keys}>
        <h4>{title}</h4>
        <slot />
    </div>
</div>

<style>
    .over {
        position: absolute;
        inset: 0;
        z-index: 30;
        display: grid;
        place-items: center;
        padding: 12px;
        box-sizing: border-box;
        color: #fff;
    }
    .scrim {
        position: absolute;
        inset: 0;
        border: 0;
        margin: 0;
        background: #05040a99;
    }
    .sheet {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
        max-width: 420px;
        max-height: 100%;
        overflow-y: auto;
        box-sizing: border-box;
        padding: 16px;
        border-radius: 18px;
        background: #1a1726;
        border: 1px solid #ffffff24;
        box-shadow: 0 20px 60px #0009;
        font-size: 13.5px;
        line-height: 1.45;
        overflow-wrap: anywhere;
    }
    h4 {
        margin: 0;
        font-size: 17px;
        font-weight: 700;
        text-transform: none;
        letter-spacing: 0;
        color: #fff;
    }
    .sheet :global(p) {
        margin: 0;
        color: #ffffffcc;
    }
    .sheet :global(.acts) {
        display: flex;
        gap: 8px;
        margin-top: 6px;
    }
    .sheet :global(.acts button) {
        flex: 1;
        min-height: 42px;
        margin: 0;
        padding: 8px 12px;
        border-radius: 999px;
        font: inherit;
        font-weight: 700;
        color: #fff;
        border: 1px solid #ffffff29;
        background: #ffffff14;
        cursor: pointer;
    }
    .sheet :global(.acts .go) {
        background: linear-gradient(135deg, #8629fc, #4156f6);
        border-color: transparent;
    }
    .sheet :global(.acts .red) {
        background: #dc2626;
        border-color: transparent;
    }
    .sheet :global(button:disabled) {
        opacity: 0.45;
        cursor: default;
    }
    .sheet :global(.good),
    .sheet :global(.warn) {
        padding: 10px 12px;
        border-radius: 12px;
        background: #4ade801a;
        border: 1px solid #4ade8059;
        color: #dcfce7;
        font-size: 13px;
        display: flex;
        gap: 8px;
        align-items: flex-start;
    }
    .sheet :global(.good svg),
    .sheet :global(.warn svg) {
        flex: none;
        margin-top: 1px;
    }
    .sheet :global(.warn) {
        background: #fbbf241a;
        border-color: #fbbf2459;
        color: #fef3c7;
    }
    .sheet :global(.fact) {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 8px 10px;
        border-radius: 12px;
        background: #ffffff0a;
        border: 1px solid #ffffff14;
    }
    .sheet :global(.fact small) {
        font-size: 11.5px;
        font-weight: 700;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: #ffffff80;
    }
    .sheet :global(.fact span),
    .sheet :global(.fact select),
    .sheet :global(.fact input) {
        display: flex;
        align-items: center;
        gap: 8px;
        font: inherit;
        font-size: 14px;
        color: #fff;
    }
    .sheet :global(.fact select),
    .sheet :global(.fact input) {
        width: 100%;
        margin: 0;
        padding: 4px 0;
        border: 0;
        background: #1a1726;
        color-scheme: dark;
    }
    .sheet :global(.fact select) {
        appearance: auto;
    }
    /* On a phone the chat button floats over the window's lower corner: the sheet's buttons stay clear of it */
    @media (max-width: 767px) {
        .over {
            padding-bottom: 80px;
        }
    }
    .sheet :global(.thumb) {
        display: flex;
        gap: 12px;
        align-items: center;
        padding: 8px;
        border-radius: 12px;
        background: #ffffff0d;
        border: 1px solid #ffffff1a;
    }
    .sheet :global(.thumb b) {
        display: block;
        font-size: 15px;
    }
    .sheet :global(.thumb small),
    .sheet :global(.quiet) {
        font-size: 12px;
        color: #ffffff8c;
    }
</style>
