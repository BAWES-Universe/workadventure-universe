<script lang="ts">
    import type { HomeChoice } from "../../../Home/HomeSheets";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import HomeSheet from "../HomeSheet.svelte";

    /** The answers to pick from for a setting: one of them, and back to the setting. */
    export let view: { title: string; options: HomeChoice[]; value: string; onSelect: (value: string) => void };

    function choose(value: string) {
        homeSheetStore.back();
        if (value !== view.value) view.onSelect(value);
    }
</script>

<HomeSheet label={view.title} title={view.title}>
    <div class="uh-scroll">
        <div class="uh-box" role="radiogroup" aria-label={view.title}>
            {#each view.options as option (option.value)}
                <button
                    type="button"
                    class="uh-row k"
                    role="radio"
                    aria-checked={option.value === view.value}
                    data-testid="choice-{option.value}"
                    on:click={() => choose(option.value)}
                >
                    <span class="mark" aria-hidden="true" />
                    <span class="uh-grow">
                        <span class="uh-t1">{option.label}</span>
                        {#if option.hint}<span class="uh-t2">{option.hint}</span>{/if}
                    </span>
                </button>
            {/each}
        </div>
    </div>
</HomeSheet>

<style>
    .uh-t1,
    .uh-t2 {
        display: block;
        white-space: normal;
    }
    .uh-t1 {
        font-weight: 500;
    }
    .mark {
        flex: none;
        width: 20px;
        height: 20px;
        border: 2px solid rgba(255, 255, 255, 0.4);
        border-radius: 10px;
    }
    [aria-checked="true"] .mark {
        border: 6px solid #a78bfa;
        background: #fff;
    }
</style>
