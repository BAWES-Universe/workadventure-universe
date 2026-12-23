<script lang="ts">
    // The small pill that says what your Brick is doing (decision 36): the Brick, the job, where it is, and one button. It
    // only draws; JobPillHost decides what it says and when.
    import type { PictureStore } from "../../../Stores/PictureStore";
    import TopRowAvatar from "../../Components/TopRow/TopRowAvatar.svelte";
    import type { PillKind } from "./JobPill";

    export let kind: PillKind;
    export let name: string;
    export let picture: PictureStore;
    export let head: string;
    export let line: string;
    /** The button's words; none once the job is over. */
    export let action: string | undefined = undefined;
    export let onAction: () => void = () => {};
    export let onOpen: () => void;
</script>

<div class="jp u-surface" class:amber={kind === "needs-you"} data-testid="brickJobPill" data-kind={kind}>
    <button type="button" class="jp-main" data-testid="brickJobPillOpen" on:click={onOpen}>
        <span class="jp-pic" aria-hidden="true">
            <TopRowAvatar pictureStore={picture} {name} ring={false} />
        </span>
        <span class="jp-tx" role="status">
            <span class="jp-h">{head}</span>
            <span class="jp-l">{line}</span>
        </span>
    </button>
    {#if action}
        <button
            type="button"
            class="jp-btn"
            class:go={kind === "needs-you"}
            data-testid="brickJobPillAction"
            on:click={onAction}>{action}</button
        >
    {/if}
</div>

<style>
    .jp {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 8px;
        border-radius: 999px;
        color: #fff;
        text-align: start;
    }
    .jp.amber {
        box-shadow: inset 0 0 0 2px #f5a524, 0 0 18px rgba(245, 165, 36, 0.35);
    }
    .jp-main {
        display: flex;
        flex: 1;
        align-items: center;
        gap: 10px;
        min-width: 0;
        min-height: 44px;
        margin: 0;
        padding: 0;
        padding-inline-start: 4px;
        border: 0;
        background: none;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .jp-pic {
        display: flex;
        flex: none;
    }
    .jp-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
    }
    .jp-h,
    .jp-l {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    .jp-h {
        font-size: 14px;
        font-weight: 700;
    }
    .jp-l {
        font-size: 12px;
        color: rgba(244, 242, 250, 0.72);
    }
    .jp-btn {
        flex: none;
        height: 44px;
        margin: 0;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.1);
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .jp-btn.go {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
</style>
