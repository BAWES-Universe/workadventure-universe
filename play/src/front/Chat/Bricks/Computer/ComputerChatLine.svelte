<script lang="ts">
    // A line about a Brick's computer in its chat (the one seamless Brick, board approved 25 Dec): "✓ Teal Brick's computer · Done",
    // with Activity to open what it did; or what the person pressed, and when. Quiet, never a bubble.
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import type { BotComputerLine } from "../../Bots/BotComputerLine";
    import { parseComputerJob } from "./BrickComputer";
    import { openComputerJobs } from "./OpenComputerJobs";
    import type { BrickRef } from "./BrickScreenStore";
    import { IconCheck, IconChevronRight } from "@wa-icons";

    export let line: BotComputerLine;
    export let brick: BrickRef | undefined;
    /** What the sender is called, for a chat that is not the person's own Brick. */
    export let name: string;
    export let at: Date | null;

    $: time = at ? at.toLocaleTimeString($locale || undefined, { hour: "numeric", minute: "2-digit" }) : "";
    $: words = $LL.chat.brick.computer;
    $: pressed =
        line.what === "stopped"
            ? words.stoppedAt({ time })
            : line.what === "took over"
            ? words.tookOverAt({ time })
            : words.handedBackAt({ time });

    function activity() {
        const job = parseComputerJob({ id: line.jobId, status: "done" });
        if (brick && job) openComputerJobs(brick, job);
    }
</script>

<!-- "Done" and its tick only for work the Brick called done; other work at rest keeps the quiet line and Activity -->
{#if line.what === "done" || line.what === "ran"}
    <div class="cl-done" data-testid="computerDoneLine">
        {#if line.what === "done"}<span class="cl-ok"><IconCheck font-size="16" /></span>{/if}
        <span class="cl-tx"
            >{line.what === "done"
                ? words.doneLine({ name: brick?.name ?? name })
                : words.ranLine({ name: brick?.name ?? name })}</span
        >
        {#if brick}
            <button type="button" class="cl-act" data-testid="computerDoneActivity" on:click={activity}
                >{words.activity()}<IconChevronRight class="cl-cv" font-size="15" /></button
            >
        {/if}
    </div>
{:else}
    <div class="cl-note" data-testid="computerPressedLine">{pressed}</div>
{/if}

<style>
    .cl-done {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 2px 8px 6px;
        padding-block: 0;
        padding-inline: 12px 4px;
        min-height: 44px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
        font-size: 13px;
        color: rgba(244, 242, 250, 0.9);
    }
    .cl-ok {
        flex: none;
        display: grid;
        color: #5eeaa8;
    }
    .cl-tx {
        flex: 1;
        min-width: 0;
    }
    .cl-act {
        display: flex;
        align-items: center;
        gap: 2px;
        flex: none;
        min-height: 44px;
        margin: 0;
        padding: 0 8px;
        border: 0;
        background: none;
        font: inherit;
        font-weight: 700;
        color: #c4b5fd;
        cursor: pointer;
    }
    :global([dir="rtl"]) .cl-act :global(.cl-cv) {
        transform: scaleX(-1);
    }
    .cl-note {
        padding: 4px 12px;
        text-align: center;
        font-size: 12px;
        color: rgba(244, 242, 250, 0.55);
    }
</style>
