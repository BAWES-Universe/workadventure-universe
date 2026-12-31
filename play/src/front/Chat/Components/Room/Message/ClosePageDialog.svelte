<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import LL from "../../../../../i18n/i18n-svelte";

    /** Asked before a web page the person has used is closed to run another. Both are file names. */
    export let closing: string;
    export let running: string;

    // Arabic names both pages, English only the one that closes: hence a value the English words do not ask for.
    $: names = { name: closing, next: running };

    const dispatch = createEventDispatcher<{ keep: void; run: void }>();

    let dialog: HTMLDivElement;
    let keep: HTMLButtonElement;

    /** Over the whole game: a card in the chat's list cannot hold it. */
    function portal(node: HTMLElement) {
        document.body.appendChild(node);
        return {
            destroy: () => node.remove(),
        };
    }

    onMount(() => {
        const opener = document.activeElement;
        keep.focus();
        return () => {
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
        };
    });

    // Caught before the chat's own Escape, so it closes the question only. Tab stays between the two buttons.
    function onKeydown(event: KeyboardEvent) {
        if (event.key === "Escape") {
            event.stopPropagation();
            dispatch("keep");
            return;
        }
        if (event.key !== "Tab") return;
        event.preventDefault();
        const buttons = [...dialog.querySelectorAll("button")];
        const next = buttons.indexOf(document.activeElement as HTMLButtonElement) + 1;
        buttons[next % buttons.length].focus();
    }
</script>

<svelte:window on:keydown|capture={onKeydown} />

<!-- svelte-ignore a11y-click-events-have-key-events -->
<div role="presentation" class="scrim pointer-events-auto" use:portal on:click|self={() => dispatch("keep")}>
    <div
        bind:this={dialog}
        class="box"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="close-page-title"
        aria-describedby="close-page-body"
        data-testid="closePageDialog"
    >
        <h2 id="close-page-title">{$LL.chat.fileViewer.closePageTitle(names)}</h2>
        <p id="close-page-body">{$LL.chat.fileViewer.closePageBody()}</p>
        <div class="acts">
            <button type="button" class="main" bind:this={keep} on:click={() => dispatch("keep")}>
                {$LL.chat.fileViewer.closePageKeep()}
            </button>
            <button type="button" class="quiet" on:click={() => dispatch("run")} data-testid="closePageRun">
                {$LL.chat.fileViewer.closePageRun()}
            </button>
        </div>
    </div>
</div>

<style>
    .scrim {
        position: fixed;
        inset: 0;
        z-index: 3000;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        background: rgba(5, 4, 10, 0.6);
    }

    .box {
        width: 100%;
        max-width: 360px;
        max-height: 100%;
        overflow: auto;
        padding: 18px;
        border-radius: 20px;
        border: 1px solid rgba(185, 166, 255, 0.28);
        background: #211e30;
        color: #fff;
    }

    h2 {
        margin: 0;
        font-size: 17px;
        font-weight: 700;
        line-height: 1.3;
        text-transform: none;
        letter-spacing: normal;
        overflow-wrap: anywhere;
    }

    p {
        margin: 10px 0 16px;
        font-size: 14px;
        color: rgba(255, 255, 255, 0.7);
    }

    /* Side by side while both fit on a line each, one above the other when the words are long. */
    .acts {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
    }

    button {
        flex: 1 1 auto;
        min-height: 44px;
        padding: 8px 16px;
        border: 0;
        border-radius: 999px;
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    }

    .quiet {
        background: rgba(255, 255, 255, 0.1);
    }

    .main {
        background: linear-gradient(90deg, #8629fe, #4156f6);
    }
</style>
