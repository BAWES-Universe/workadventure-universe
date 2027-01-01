<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { tapRequestText, type KeyTapCheck } from "./KeyForm";

    /**
     * The exact request a tap on "Check and save" would send: the request line and every header as they are sent, then the content when there is
     * one. Always read left to right, in every language: an address and a header are not translated, and right-to-left reordering would move their punctuation.
     */
    export let tap: KeyTapCheck;
    export let host: string;
    export let where: string;

    $: text = $LL.chat.brick.apps;
</script>

<div class="ks-tap" data-testid="keySheetTap">
    <p class="ks-note">{text.keyTapIntro({ host, where })}</p>
    <code class="ks-req" dir="ltr" data-testid="keySheetTapRequest">{tapRequestText(tap)}</code>
    {#if tap.body}
        <p class="ks-note">{text.keyTapBody()}</p>
        <code class="ks-req" dir="ltr" data-testid="keySheetTapBody">{tap.body}</code>
    {/if}
</div>

<style>
    .ks-tap {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .ks-note {
        margin: 0;
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .ks-req {
        display: block;
        max-height: 120px;
        overflow: auto;
        padding: 8px 10px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.06);
        font-size: 12px;
        line-height: 1.4;
        color: #fff;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
    }
</style>
