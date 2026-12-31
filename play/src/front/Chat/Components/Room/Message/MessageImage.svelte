<script lang="ts">
    import type { Readable } from "svelte/store";
    import EmojiWords from "../../../../Components/EmojiPicker/EmojiWords.svelte";
    import { getAttachmentOpenUrl } from "../../../../Utils/AttachmentUrls";
    import { unwrapLinks } from "../../../LinkPreview/ChatLinks";
    import { getMediaCaption, getSaveableFiles } from "../MessageActions/messageActions";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import FilePreview from "../../../../FileViewer/FilePreview.svelte";
    import Lightbox from "./Lightbox.svelte";

    export let content: Readable<ChatMessageContent>;

    let showLightbox = false;
    let imagePreview: string | undefined;
    let face: FilePreview | undefined;
    $: filename = getSaveableFiles("image", $content)[0]?.name ?? $content.filename ?? $content.body;
    $: special = /\.(heic|heif|psd)$/i.test(filename);

    function openLightbox(e: MouseEvent) {
        e.preventDefault();
        // Still loading: there's no image to show yet.
        if (!$content.url || face?.loadLarge()) return;
        showLightbox = true;
    }

    // The file name a Matrix picture carries as its body is not a caption.
    $: caption = getMediaCaption($content);
</script>

<a
    href={getAttachmentOpenUrl($content.url)}
    target="_blank"
    rel="noopener noreferrer"
    class="cursor-pointer relative group block p-1 pb-0"
    on:click={openLightbox}
>
    <div
        class="bg-contrast/50 p-1 rounded absolute top-2 right-2 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all h-fit w-fit"
    >
        <div class="hover:bg-white/10 rounded-sm p-1">
            <svg
                xmlns="http://www.w3.org/2000/svg"
                class="block"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                stroke-width="1.5"
                stroke="#ffffff"
                fill="none"
                stroke-linecap="round"
                stroke-linejoin="round"
            >
                <path stroke="none" d="M0 0h24v24H0z" fill="none" />
                <path d="M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6" />
                <path d="M11 13l9 -9" />
                <path d="M15 4h5v5" />
            </svg>
        </div>
    </div>
    {#if special}
        <FilePreview
            optedIn={$content.requestedFile}
            bind:this={face}
            name={filename}
            sizeBytes={$content.fileSize ?? null}
            href={$content.url}
            thumbnail={$content.thumbnail}
            on:ready={(event) => (imagePreview = event.detail.picture)}
        />
        <div dir="auto" class="truncate text-sm">{filename}</div>
    {:else if $content.url}
        <img
            class="w-full object-cover max-h-52 rounded"
            src={$content.url}
            alt={unwrapLinks($content.body)}
            draggable="false"
        />
    {:else if $content.thumbnail}<img src={$content.thumbnail} class="w-full rounded" alt="" draggable="false" />
    {:else}
        <!-- Matrix images are fetched with the access token first -->
        <div class="w-48 max-w-full h-32 rounded bg-white/10 animate-pulse" data-testid="messageImageLoading" />
    {/if}
</a>

{#if caption}
    <div class="px-2 py-1 text-sm text-white/90"><EmojiWords content={$content} words={unwrapLinks(caption)} /></div>
{/if}

<Lightbox
    src={$content.url}
    imagePreview={special ? imagePreview ?? $content.thumbnail : undefined}
    alt={unwrapLinks($content.body)}
    filename={getSaveableFiles("image", $content)[0]?.name}
    show={showLightbox}
    hasPrev={false}
    hasNext={false}
    on:close={() => (showLightbox = false)}
/>
