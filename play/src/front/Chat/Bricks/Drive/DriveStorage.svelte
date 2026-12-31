<script lang="ts">
    // The one storage bar (approved item 28): what is used, by kind, and what looks safe to clear
    import { createEventDispatcher } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { fileSize } from "../fileSize";
    import type { DriveOverview } from "./Drive";
    import { IconSparkles } from "@wa-icons";

    export let drive: DriveOverview;
    /** What "Free up space" would clear; undefined while it is being looked at. */
    export let clearable: number | undefined = undefined;
    export let asking = false;

    const send = createEventDispatcher<{ more: void; free: void }>();

    $: kinds = [
        { id: "projects", label: $LL.chat.drive.projects(), color: "#8f5bff", bytes: drive.parts.projects },
        { id: "media", label: $LL.chat.drive.media(), color: "#38bdf8", bytes: drive.parts.media },
        { id: "documents", label: $LL.chat.drive.documents(), color: "#fbbf24", bytes: drive.parts.documents },
        { id: "other", label: $LL.chat.drive.other(), color: "#6b6680", bytes: drive.parts.other },
    ];
    // Without an amount the bar is only what is used, by kind
    $: whole = Math.max(drive.limit ?? 0, drive.used, 1);
</script>

<section class="drv-store" data-testid="driveStorage">
    <div class="drv-head">
        <p class="drv-used">
            <b>{fileSize(drive.used, $locale)}</b>
            <span
                >{drive.limit === null
                    ? $LL.chat.drive.used()
                    : $LL.chat.drive.usedOf({ limit: fileSize(drive.limit, $locale) })}</span
            >
        </p>
        <!-- Nothing about a limit, and nothing to get more of, until there is one -->
        {#if drive.limit !== null}
            {#if drive.asked}
                <span class="drv-note" data-testid="driveAsked">{$LL.chat.drive.asked()}</span>
            {:else}
                <button
                    type="button"
                    class="drv-btn go"
                    disabled={asking}
                    data-testid="driveGetMore"
                    on:click={() => send("more")}>{$LL.chat.drive.getMore()}</button
                >
            {/if}
        {/if}
    </div>
    <div class="drv-bar" aria-hidden="true">
        {#each kinds as kind (kind.id)}
            {#if kind.bytes > 0}
                <i style="width:{(kind.bytes / whole) * 100}%;background:{kind.color}" />
            {/if}
        {/each}
    </div>
    <ul class="drv-legend">
        {#each kinds as kind (kind.id)}
            <li data-testid="drivePart-{kind.id}">
                <i style="background:{kind.color}" />{kind.label}
                <span class="drv-sr">{fileSize(kind.bytes, $locale)}</span>
            </li>
        {/each}
    </ul>
    {#if drive.limit !== null && drive.used >= drive.limit}
        <p class="drv-note drv-bad" data-testid="driveFull">{$LL.chat.drive.full()}</p>
    {/if}
    <div class="drv-safe">
        <span class="drv-spark"><IconSparkles font-size="18" /></span>
        <span class="drv-safe-text" data-testid="driveSafe"
            >{clearable
                ? $LL.chat.drive.safeToClear({ size: fileSize(clearable, $locale) })
                : $LL.chat.drive.freeUpLead()}</span
        >
        <button type="button" class="drv-link" data-testid="driveFreeUp" on:click={() => send("free")}
            >{$LL.chat.drive.freeUp()}</button
        >
    </div>
</section>

<style>
    .drv-store {
        display: flex;
        flex-direction: column;
        flex: none;
        gap: 10px;
        padding: 16px 18px 6px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 20px;
        background: rgba(255, 255, 255, 0.04);
    }
    .drv-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
    }
    .drv-used {
        margin: 0;
        color: rgba(244, 242, 250, 0.64);
        font-size: 14px;
    }
    .drv-used b {
        font-size: 24px;
        color: #fff;
    }
    .drv-bar {
        display: flex;
        gap: 2px;
        height: 12px;
        overflow: hidden;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.12);
    }
    .drv-bar i {
        display: block;
        height: 100%;
    }
    .drv-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 16px;
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .drv-legend li {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .drv-legend i {
        width: 9px;
        height: 9px;
        border-radius: 9px;
    }
    .drv-sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
    }
    .drv-safe {
        display: flex;
        align-items: center;
        gap: 9px;
        padding-top: 4px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .drv-spark {
        display: inline-flex;
        color: #b9a6ff;
    }
    .drv-safe-text {
        flex: 1;
        font-size: 13.5px;
        color: rgba(244, 242, 250, 0.72);
    }
</style>
