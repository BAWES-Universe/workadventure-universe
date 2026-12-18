<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { formatFileSize, textEncodingOf } from "../../../FileViewer/fileKinds";
    import { MB, fileLimits } from "../../../FileViewer/FileLimits";
    import { runSharedPage } from "../../../FileViewer/sharedHtml";
    import FileViewerText from "./FileViewerText.svelte";
    import { IconCode, IconPlayerPlayFilled, IconWorld } from "@wa-icons";

    export let name: string;
    export let bytes: ArrayBuffer;
    export let visible: boolean;

    const pageLimit = fileLimits.htmlPageMb * MB;
    let code = false;
    let page: string | undefined;
    $: if (!visible || code) page = undefined;

    function run() {
        if (!visible || bytes.byteLength > pageLimit) return;
        const data = new Uint8Array(bytes);
        page = new TextDecoder(textEncodingOf(data)).decode(data);
    }
</script>

<div class="modes" role="group" aria-label={$LL.chat.fileViewer.htmlView()}>
    <button type="button" on:click={() => (code = false)} aria-pressed={!code} data-testid="htmlPage">
        <IconWorld font-size="17" />
        {$LL.chat.fileViewer.htmlPage()}
    </button>
    <button type="button" on:click={() => (code = true)} aria-pressed={code} data-testid="htmlCode">
        <IconCode font-size="17" />
        {$LL.chat.fileViewer.htmlCode()}
    </button>
</div>

{#if code}
    <FileViewerText {bytes} {name} kind="code" on:download on:failed />
{:else if bytes.byteLength > pageLimit}
    <div class="prompt" data-testid="htmlLimit">
        <p>{$LL.chat.fileViewer.htmlLimit({ size: formatFileSize(pageLimit) })}</p>
        <button type="button" on:click={() => (code = true)}>{$LL.chat.fileViewer.htmlShowCode()}</button>
    </div>
{:else if page !== undefined}
    <iframe title={$LL.chat.fileViewer.htmlPage()} data-testid="htmlFrame" use:runSharedPage={page} />
{:else}
    <div class="prompt">
        <IconWorld font-size="36" />
        <b>{$LL.chat.fileViewer.htmlTitle()}</b>
        <p>{$LL.chat.fileViewer.htmlHint()}</p>
        <button type="button" on:click={run} data-testid="htmlRun">
            <IconPlayerPlayFilled font-size="18" />
            {$LL.chat.fileViewer.htmlRun()}
        </button>
    </div>
{/if}

<style>
    .modes {
        flex: none;
        display: flex;
        gap: 4px;
        padding: 5px 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    }
    button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        background: transparent;
        color: #d6d4e6;
        border-radius: 12px;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    }
    button:hover {
        background: rgba(255, 255, 255, 0.08);
    }
    button[aria-pressed="true"] {
        background: rgba(185, 166, 255, 0.18);
        color: #e1d8ff;
    }
    button:focus-visible {
        outline: 2px solid #e1d8ff;
        outline-offset: 2px;
    }
    .prompt {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        margin: auto;
        padding: 28px;
        gap: 14px;
        overflow: auto;
        max-width: 390px;
        color: #c7b8ff;
    }
    .prompt b {
        font-size: 19px;
        color: white;
    }
    .prompt p {
        margin: 0;
        font-size: 15px;
        line-height: 1.55;
        color: #d6d4e6;
    }
    .prompt button {
        margin-top: 6px;
        background: #b9a6ff;
        color: #211438;
    }
    .prompt button:hover {
        background: #d0c3ff;
    }
    iframe {
        flex: 1;
        border: 0;
        width: 100%;
        min-height: 0;
        background: #fff;
    }
</style>
