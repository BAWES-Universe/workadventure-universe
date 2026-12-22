<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";

    /** Walk in, the same words and shape wherever a room can be walked in. Bright where it is the next step to take. */
    export let bright = false;
    export let label: string | undefined = undefined;
    export let testId = "walkIn";
</script>

<button type="button" class="walk-in" class:bright aria-label={label} data-testid={testId} on:click|stopPropagation>
    {$LL.home.place.walkIn()}
</button>

<style>
    .walk-in {
        flex: none;
        height: 36px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        font-size: 13.5px;
        font-weight: 700;
        white-space: nowrap;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
    }
    .walk-in.bright {
        border-color: transparent;
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .walk-in:focus-visible {
        outline: none;
        box-shadow: 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .walk-in:hover {
            filter: brightness(1.12);
        }
    }
    .walk-in:active {
        filter: brightness(1.2);
    }
</style>
