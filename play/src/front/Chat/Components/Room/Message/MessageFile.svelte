<script lang="ts">
    import type { Readable } from "svelte/store";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import LL from "../../../../../i18n/i18n-svelte";
    import { chatFileOpensInViewer } from "../../../../FileViewer/fileKinds";
    import { isPageFile } from "../../../../FileViewer/htmlPage";
    import { unwrapLinks } from "../../../LinkPreview/ChatLinks";
    import ViewableFileCard from "./ViewableFileCard.svelte";
    import PageFileCard from "./PageFileCard.svelte";

    export let content: Readable<ChatMessageContent>;

    // --- File type icon info (copied from MessageGallery.svelte) ---
    interface FileTypeInfo {
        color: string;
        label: string;
    }

    function getFileTypeInfo(url: string | undefined): FileTypeInfo {
        const ext = url?.split("?")[0]?.split(".").pop()?.toLowerCase();
        switch (ext) {
            case "pdf":
                return { color: "#E53935", label: "PDF" };
            case "doc":
            case "docx":
                return { color: "#1976D2", label: "DOC" };
            case "xls":
            case "xlsx":
            case "csv":
                return { color: "#43A047", label: "XLS" };
            case "ppt":
            case "pptx":
                return { color: "#FB8C00", label: "PPT" };
            case "zip":
            case "rar":
            case "7z":
            case "tar":
            case "gz":
                return { color: "#FDD835", label: "ZIP" };
            default:
                return { color: "#757575", label: "FILE" };
        }
    }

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
    $: info = getFileTypeInfo($content.filename ?? $content.url);
    $: displayName = $content.filename ?? getFilenameFromUrl($content.url);
    // A file the viewer can show opens beside the map when tapped, with a separate Download button. Any other file
    // keeps the card it always had: a download link.
    $: viewable = $content.url !== undefined && chatFileOpensInViewer(displayName);
    // A file that no longer exists: no link, and its card says it is gone
    $: gone = $content.mediaGone === true && !$content.url;
    // A web page file shows itself in the chat: a small one runs, a big one asks first.
    $: page =
        isPageFile(displayName) &&
        !gone &&
        !$content.mediaFailed &&
        ($content.url !== undefined || $content.deferred !== undefined || $content.asked === true);
    $: hasCaption = $content.body && $content.body.trim() && $content.body !== $content.filename;
</script>

{#if page}
    <PageFileCard url={$content.url} name={displayName} deferred={$content.deferred} asked={$content.asked} />
{:else if viewable && $content.url}
    <ViewableFileCard url={$content.url} name={displayName} />
{:else}
    <!-- A link only once the file is ready: until its blob: URL is fetched there is nothing to open. -->
    <svelte:element
        this={$content.url ? "a" : "div"}
        href={$content.url}
        target={$content.url ? "_blank" : undefined}
        rel={$content.url ? "noopener noreferrer" : undefined}
        download={$content.url ? displayName : undefined}
        aria-busy={$content.url || gone ? undefined : "true"}
        data-testid={gone ? "messageFileGone" : undefined}
        class="flex items-center gap-3 p-2 rounded-lg bg-white/5 transition-colors group {$content.url
            ? 'hover:bg-white/10'
            : 'opacity-60'}"
    >
        <!-- File type icon badge -->
        <div
            class="flex-shrink-0 w-10 h-10 rounded-lg flex items-center justify-center text-white text-[10px] font-bold tracking-wide"
            style="background: {info.color};"
        >
            {info.label}
        </div>
        <!-- Filename + open link -->
        <div class="flex-1 min-w-0">
            <div class="text-sm text-white/90 truncate">{displayName}</div>
            <div class="text-[10px] text-white/40">
                {$content.url ? $LL.chat.file.clickToOpen() : gone ? $LL.chat.file.gone() : $LL.chat.loader()}
            </div>
        </div>
        <!-- Download/open icon -->
        <div class:hidden={gone} class="flex-shrink-0 opacity-40 group-hover:opacity-80 transition-opacity">
            <svg
                xmlns="http://www.w3.org/2000/svg"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                stroke="#ffffff"
                fill="none"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
            >
                <path d="M21 15v4a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-4" />
                <path d="M7 10l5 5l5 -5" />
                <path d="M12 15l0 -12" />
            </svg>
        </div>
    </svelte:element>
{/if}

<!-- Caption/text below file card -->
{#if hasCaption}
    <div dir="auto" class="px-2 py-1 text-sm text-white/90">{unwrapLinks($content.body)}</div>
{/if}
