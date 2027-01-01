<script lang="ts">
    import { liveLabels } from "./liveWords";

    export let stop: () => void;
    export let locale: string;
</script>

<button
    type="button"
    data-testid="stopWriting"
    aria-label={liveLabels(locale).stop}
    title={liveLabels(locale).stop}
    on:click={stop}
>
    <span aria-hidden="true" />
</button>

<style>
    /* https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html */
    button {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        flex: 0 0 44px;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: white;
        padding: 0;
        margin: 0;
        align-self: center;
        cursor: pointer;
    }
    span {
        display: block;
        width: 11px;
        height: 11px;
        border-radius: 2px;
        background: currentColor;
        box-shadow: 0 0 0 10px rgb(255 255 255 / 0.14);
    }
    button:focus-visible {
        outline: 2px solid #c4b5fd;
    }
</style>
