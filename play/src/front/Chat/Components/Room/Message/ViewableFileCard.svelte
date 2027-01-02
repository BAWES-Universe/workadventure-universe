<script lang="ts">
    import { getContext, onMount } from "svelte";
    import LL, { locale } from "../../../../../i18n/i18n-svelte";
    import { saveMessageFiles } from "../MessageActions/availableActions";
    import { extensionOf, formatFileSize, chatFileOpensInViewer } from "../../../../FileViewer/fileKinds";
    import {
        openChatFileInNewTab,
        openChatFileInViewer,
        openFileViewerKeys,
    } from "../../../../FileViewer/openFileViewer";
    import FilePreview from "../../../../FileViewer/FilePreview.svelte";
    import { detailsOf, type Preview } from "../../../../FileViewer/preview/preview";
    import { MESSAGE_SENDER_CONTEXT, type MessageSenderInfo } from "./messageSenderContext";
    import { IconDownload } from "@wa-icons";

    const SEPARATOR = " · ";

    /** The blob: URL the chat fetched the file into. */
    export let url: string;
    export let name: string;

    const sender = getContext<MessageSenderInfo | undefined>(MESSAGE_SENDER_CONTEXT);

    export let optedIn = false;
    export let size: number | undefined = undefined;
    export let thumbnail: string | undefined = undefined;
    let preview: Preview | undefined;
    let face: FilePreview | undefined;

    $: type = detailsOf(name, preview, $locale);
    $: badge = extensionOf(name).toUpperCase().slice(0, 6);
    $: isOpen = $openFileViewerKeys.has(`chat:${url}`);
    onMount(() => {
        // The size comes from the copy chat already holds in memory: nothing is downloaded again.
        if (size !== undefined || !url.startsWith("blob:")) return;
        fetch(url)
            .then((response) => response.blob())
            .then((blob) => (size = blob.size))
            .catch(() => undefined);
    });

    function open(event: MouseEvent) {
        if (event.button !== 0) return;
        event.preventDefault();
        if (face?.loadLarge()) return;
        if (!chatFileOpensInViewer(name)) {
            save();
            return;
        }
        // Ctrl or Cmd click is the way to open it elsewhere: the browser's own viewer, in a new tab.
        if (event.ctrlKey || event.metaKey) {
            openChatFileInNewTab({ url, name });
            return;
        }
        openChatFileInViewer({ url, name, senderName: sender?.name, sentByMe: sender?.isMine });
    }

    function save() {
        saveMessageFiles([{ url, name }]).catch((error) => console.error(error));
    }
</script>

<div class="file-card relative overflow-hidden bg-white/5" class:open={isOpen} data-testid="fileCard">
    <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        download={name}
        class="block text-inherit no-underline"
        aria-label={$LL.chat.fileViewer.openFile({ name })}
        on:click={open}
    >
        {#if !/\.html?$/i.test(name)}
            <FilePreview
                bind:this={face}
                {optedIn}
                href={url}
                {name}
                sizeBytes={size ?? null}
                {thumbnail}
                on:ready={(event) => (preview = event.detail)}
            />
        {/if}
        <div class="min-w-0 py-2 ps-3 pe-12">
            <div class="text-sm text-white/90 truncate" dir="auto">{name}</div>
            <div class="text-[11px] text-white/70 truncate mt-0.5">
                <bdi>{type}</bdi>{#if size !== undefined}{SEPARATOR}<bdi dir="ltr">{formatFileSize(size)}</bdi>{/if}
                {#if badge && !type.startsWith(badge)}{SEPARATOR}<bdi dir="ltr">{badge}</bdi>{/if}
            </div>
        </div>
    </a>
    <button
        type="button"
        class="download-button"
        title={$LL.chat.fileViewer.download()}
        aria-label={$LL.chat.fileViewer.downloadFile({ name })}
        on:click={save}
        data-testid="fileCardDownload"
    >
        <IconDownload font-size="18" />
    </button>
</div>

<style>
    /* A width in pixels, so a long file name cannot stretch the message around the card. */
    .file-card {
        width: 280px;
        max-width: 100%;
        min-width: min(190px, 100%);
        border-radius: 8px;
    }

    .file-card :global(.file-preview) {
        border-radius: 8px;
    }

    /* The file that is open in the viewer: soft violet, as a picked card. */
    .file-card.open {
        outline: 2px solid #b9a6ff;
        outline-offset: -2px;
        background: rgba(185, 166, 255, 0.12);
    }

    .download-button {
        position: absolute;
        inset-inline-end: 4px;
        bottom: 5px;
        flex: none;
        width: 40px;
        height: 40px;
        padding: 0;
        border-radius: 10px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: rgba(255, 255, 255, 0.04);
        color: #fff;
        display: grid;
        place-items: center;
        cursor: pointer;
    }

    .download-button:hover {
        background: rgba(255, 255, 255, 0.1);
    }

    @media (pointer: coarse) {
        .download-button {
            width: 44px;
            height: 44px;
        }
    }
</style>
