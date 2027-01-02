<script lang="ts">
    import { readable, type Readable } from "svelte/store";
    import { locale } from "../../../i18n/i18n-svelte";
    import { sharePanelWords } from "../../../i18n/sharePanel";
    import { openSharePanel } from "../../Artifacts/Share/open";
    import type { DiscoverNotice } from "./Brick";
    import { IconSparkles } from "@wa-icons";

    /**
     * Under a Brick's "isn't on Discover" message (Share panel board 5A): ask it to fix the page, or see why. The first
     * is there only while the message is the newest (`send`), and a tap sends those words as the person's own.
     */
    export let notice: DiscoverNotice;
    export let send: ((words: string) => void) | undefined = undefined;
    export let deleted: Readable<boolean> = readable(false);

    let sent = false;
    $: words = sharePanelWords($locale);
    $: ask = notice.reason === "secret_found" ? words.removeIt : words.fixIt;

    function tap() {
        if (sent || !send) return;
        sent = true;
        send(ask);
    }
</script>

{#if !$deleted}
    <div class="actions" data-testid="discoverNoticeActions">
        {#if send && !sent}
            <button type="button" class="go" data-testid="discoverNoticeFix" on:click={tap}
                ><IconSparkles font-size="16" />{ask}</button
            >
        {/if}
        <button
            type="button"
            data-testid="discoverNoticeWhy"
            on:click={() => openSharePanel(notice.artifact, notice.title, "why")}>{words.seeWhy}</button
        >
    </div>
{/if}

<style>
    /* Under the message, in line with its words */
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin: 4px 16px 8px 52px;
    }
    :global([dir="rtl"]) .actions {
        margin: 4px 52px 8px 16px;
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 36px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    button.go {
        border-color: transparent;
        background: linear-gradient(135deg, #7c2df2, #4156f6);
    }
    button:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    @media (pointer: coarse) {
        button {
            min-height: 44px;
        }
    }
</style>
