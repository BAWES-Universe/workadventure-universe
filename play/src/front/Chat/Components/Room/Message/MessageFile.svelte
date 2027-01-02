<script lang="ts">
    import type { Readable } from "svelte/store";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import LL, { locale } from "../../../../../i18n/i18n-svelte";
    import { detailsOf, reasonLabel } from "../../../../FileViewer/preview/preview";
    import { formatFileSize } from "../../../../FileViewer/fileKinds";
    import FilePreview from "../../../../FileViewer/FilePreview.svelte";
    import { unwrapLinks } from "../../../LinkPreview/ChatLinks";
    import ViewableFileCard from "./ViewableFileCard.svelte";

    export let content: Readable<ChatMessageContent>;

    // --- Extract filename from URL as fallback ---
    function getFilenameFromUrl(url: string | undefined): string {
        if (!url) return "file";
        const pathPart = url.split("?")[0];
        const segments = pathPart.split("/");
        const filename = segments[segments.length - 1] || "file";
        try {
            return decodeURIComponent(filename);
        } catch {
            return filename;
        }
    }

    // Matrix files load from a blob: URL, so the type and name come from the file name when there is one.
    $: displayName = $content.filename ?? getFilenameFromUrl($content.url);
    // A file that no longer exists: no link, and its card says it is gone
    $: gone = $content.mediaGone === true && !$content.url;
    $: hasCaption = $content.body && $content.body.trim() && $content.body !== $content.filename;
</script>

<div class="file-message">
    <div class="p-2" class:pb-0={hasCaption}>
        {#if $content.url}
            {#key $content.url}
                <ViewableFileCard
                    url={$content.url}
                    name={displayName}
                    size={$content.fileSize}
                    optedIn={$content.requestedFile}
                    thumbnail={$content.thumbnail}
                />
            {/key}
        {:else if $content.loadFile}
            <button
                type="button"
                class="block text-start overflow-hidden rounded bg-white/5"
                style="width:280px;max-width:100%"
                on:click={$content.loadFile}
            >
                <span class="relative block">
                    <FilePreview name={displayName} thumbnail={$content.thumbnail} />
                    <span class="absolute inset-0 flex items-center justify-center"
                        ><span class="bg-black/60 rounded px-2 py-1 text-sm">{reasonLabel("large", $locale)}</span
                        ></span
                    >
                </span>
                <span dir="auto" class="block truncate px-3 pt-2 text-sm">{displayName}</span>
                <span class="block truncate px-3 pb-2 text-[11px]"
                    >{detailsOf(displayName, undefined, $locale)} · {formatFileSize($content.fileSize ?? 0)}</span
                >
            </button>
        {:else if gone || $content.mediaFailed}
            <div data-testid={gone ? "messageFileGone" : undefined} class="p-2 rounded-lg bg-white/5">
                <div dir="auto">{displayName}</div>
                {gone ? $LL.chat.file.gone() : $LL.chat.audioFile.cantLoad()}
            </div>
        {:else}
            <div
                aria-busy="true"
                class="overflow-hidden rounded bg-white/5"
                style="width:280px;max-width:100%;min-width:min(190px,100%)"
            >
                <FilePreview name={displayName} thumbnail={$content.thumbnail} />
                <div class="min-w-0 py-2 ps-3 pe-12">
                    <div class="text-sm truncate" dir="auto">{displayName}</div>
                    <div class="text-[11px] truncate mt-0.5">{$LL.chat.loader()}</div>
                </div>
            </div>
        {/if}
    </div>

    <!-- Caption/text below file card -->
    {#if hasCaption}
        <div dir="auto" class="px-2 py-1 text-sm text-white/90">{unwrapLinks($content.body)}</div>
    {/if}
</div>

<style>
    /* The card and its caption are one width: a long caption wraps under the card instead of widening the message. */
    .file-message {
        width: 296px;
        max-width: 100%;
    }
</style>
