<script lang="ts">
    import { readable, type Readable } from "svelte/store";
    import EmojiWords from "../../../../Components/EmojiPicker/EmojiWords.svelte";
    import { getAttachmentOpenUrl, isSvgAttachmentUrl } from "../../../../Utils/AttachmentUrls";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import LL from "../../../../../i18n/i18n-svelte";
    import { unwrapLinks } from "../../../LinkPreview/ChatLinks";
    import FilePreview from "../../../../FileViewer/FilePreview.svelte";
    import Lightbox from "./Lightbox.svelte";
    import ViewableFileCard from "./ViewableFileCard.svelte";
    import MessageFile from "./MessageFile.svelte";
    import MessageAudioFile from "./MessageAudioFile.svelte";

    export let content: Readable<ChatMessageContent>;
    /**
     * Keeps the block about one picture wide, however wide the chat is (a chat that keeps one message per file: direct, group and Brick
     * chats). Left off, as in nearby chat, the block takes the width its bubble has.
     */
    export let capped = false;

    let showLightbox = false;
    let lightboxIndex = 0;
    const previews: Record<string, string | undefined> = {};
    /** The pictures no browser shows by itself (PSD, HEIC), each drawn by its own reader. */
    const faces: Record<string, FilePreview | null> = {};
    const drawnHere = (item: GalleryItem | undefined) => !!item && /\.(psd|heic|heif)$/i.test(item.filename);

    // --- Type detection from URL extension ---
    type MediaType = "image" | "video" | "audio" | "file";

    function inferMediaType(url: string): MediaType {
        if (isSvgAttachmentUrl(url)) return "image";
        const pathPart = url.split("?")[0];
        const ext = pathPart.split(".").pop()?.toLowerCase();
        if (!ext) return "file";
        switch (ext) {
            case "psd":
            case "heic":
            case "heif":
            case "png":
            case "jpg":
            case "jpeg":
            case "gif":
            case "webp":
            case "bmp":
            case "svg":
                return "image";
            case "mp4":
            case "webm":
            case "ogg":
            case "mov":
            case "avi":
            case "mkv":
                return "video";
            case "mp3":
            case "wav":
            case "aac":
            case "flac":
            case "m4a":
            case "wma":
                return "audio";
            default:
                return "file";
        }
    }

    // --- Extract filename from URL ---
    function getFilename(url: string): string {
        const pathPart = url.split("?")[0];
        const segments = pathPart.split("/");
        const filename = segments[segments.length - 1] || "file";
        // Decode URI-encoded characters
        try {
            return decodeURIComponent(filename);
        } catch {
            return filename;
        }
    }

    // --- Categorize all URLs ---
    interface GalleryItem {
        url: string;
        type: MediaType;
        thumbnail?: string;
        sizeBytes?: number;
        optedIn?: boolean;
        filename: string;
    }

    let allItems: GalleryItem[] = [];
    $: {
        const next: GalleryItem[] = [];
        const seen = new Set<string>();
        const names = $content.fileNames ?? [];
        let nameIdx = 0;
        const add = (u: string) => {
            if (u) {
                if (!seen.has(u)) {
                    seen.add(u);
                    next.push({
                        url: u,
                        thumbnail: $content.itemMedia?.[nameIdx]?.thumbnail,
                        sizeBytes: $content.itemMedia?.[nameIdx]?.fileSize,
                        optedIn: $content.itemMedia?.[nameIdx]?.requestedFile,
                        // A file kept by the chat server has an address with no ending: the content says what it is
                        type: $content.itemTypes?.[nameIdx] ?? inferMediaType(u),
                        filename: names[nameIdx] ?? getFilename(u),
                    });
                }
                nameIdx++;
            }
        };
        if ($content.url) add($content.url);
        if ($content.urls) for (const u of $content.urls) add(u);
        allItems = next;
    }

    // Items that go in the lightbox: images + videos
    $: lightboxItems = allItems.filter((item) => item.type === "image" || item.type === "video");
    // Audio items for inline player cards
    $: audioItems = allItems.filter((item) => item.type === "audio");
    // Non-audio file items for file cards
    $: docItems = allItems.filter((item) => item.type === "file");

    // Thumbnail URLs for the lightbox strip (images + videos)
    $: lightboxThumbnails = lightboxItems.map((item) => item.url);
    $: currentLightboxItem = lightboxItems[lightboxIndex];

    /** Saves the file under its real name instead of opening it in a tab (the link stays for a long press). */
    function audioContent(item: GalleryItem): Readable<ChatMessageContent> {
        return readable({
            body: item.filename,
            requestedFile: item.optedIn,
            fileSize: item.sizeBytes,
            url: item.url,
            urls: undefined,
            filename: item.filename,
            fileNames: undefined,
        });
    }

    function openLightbox(index: number) {
        // Too large to be read unasked: this tap loads it, the next one opens it
        const item = lightboxItems[index];
        if (drawnHere(item) && faces[item.url]?.loadLarge()) return;
        lightboxIndex = index;
        showLightbox = true;
    }
</script>

<div class="gallery-container" class:gallery-capped={capped}>
    <!-- IMAGE ZONE: images + videos in a grid -->
    {#each $content.deferredFiles ?? [] as file (file.loadFile)}
        <MessageFile content={readable({ ...file, body: file.filename ?? "" })} />
    {/each}
    {#if allItems.length === 0 && !$content.deferredFiles}
        <!-- Nothing to show yet: a chat that fetches its files with the access token has no address until each file is here -->
        {#if $content.mediaGone}
            <div class="px-2 py-2 text-sm text-white/60" data-testid="messageGalleryGone">{$LL.chat.file.gone()}</div>
        {:else if $content.mediaFailed}
            <div class="px-2 py-2 text-sm text-white/60" data-testid="messageGalleryFailed">
                {$LL.chat.audioFile.cantLoad()}
            </div>
        {:else}
            <div class="p-1 pb-0">
                <div
                    class="w-48 max-w-full h-32 rounded bg-white/10 animate-pulse"
                    data-testid="messageGalleryLoading"
                />
            </div>
        {/if}
    {:else if lightboxItems.length === 1}
        <!-- Single image/video: render like MessageImage -->
        <a
            href={getAttachmentOpenUrl(lightboxItems[0].url)}
            target="_blank"
            rel="noopener noreferrer"
            class="cursor-pointer relative group block p-1 pb-0"
            on:click|preventDefault={() => openLightbox(0)}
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
            {#if lightboxItems[0].type === "video"}
                <FilePreview
                    name={lightboxItems[0].filename}
                    href={lightboxItems[0].url}
                    optedIn={lightboxItems[0].optedIn}
                    thumbnail={lightboxItems[0].thumbnail}
                    sizeBytes={lightboxItems[0].sizeBytes ?? null}
                    galleryVideo
                />
            {:else if drawnHere(lightboxItems[0])}
                <FilePreview
                    bind:this={faces[lightboxItems[0].url]}
                    name={lightboxItems[0].filename}
                    href={lightboxItems[0].url}
                    optedIn={lightboxItems[0].optedIn}
                    thumbnail={lightboxItems[0].thumbnail}
                    sizeBytes={lightboxItems[0].sizeBytes ?? null}
                    on:ready={(event) => (previews[lightboxItems[0].url] = event.detail.picture)}
                />
            {:else}
                <img
                    class="w-full object-cover max-h-52 rounded"
                    src={lightboxItems[0].url}
                    alt={unwrapLinks($content.body)}
                    draggable="false"
                />
            {/if}
        </a>
    {:else if lightboxItems.length === 2}
        <!-- 2 items: side by side -->
        <div class="grid grid-cols-2 gap-0.5 p-1">
            {#each lightboxItems as item, i (item.url)}
                <button
                    class="relative group overflow-hidden rounded cursor-pointer"
                    on:click={() => openLightbox(i)}
                    aria-label="Open media {i + 1}"
                >
                    {#if item.type === "video"}
                        <FilePreview
                            name={item.filename}
                            href={item.url}
                            optedIn={item.optedIn}
                            thumbnail={item.thumbnail}
                            sizeBytes={item.sizeBytes ?? null}
                            galleryVideo
                        />
                    {:else if drawnHere(item)}
                        <FilePreview
                            bind:this={faces[item.url]}
                            name={item.filename}
                            href={item.url}
                            optedIn={item.optedIn}
                            thumbnail={item.thumbnail}
                            sizeBytes={item.sizeBytes ?? null}
                            on:ready={(event) => (previews[item.url] = event.detail.picture)}
                        />
                    {:else}
                        <img
                            class="w-full h-40 object-cover"
                            src={item.url}
                            alt={unwrapLinks($content.body)}
                            draggable="false"
                        />
                    {/if}
                    <div
                        class="pointer-events-none absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors"
                    />
                </button>
            {/each}
        </div>
    {:else if lightboxItems.length === 3}
        <!-- 3 items: one large + two small -->
        <div class="grid grid-cols-2 gap-0.5 p-1" style="grid-template-rows: 1fr 1fr;">
            <button
                class="relative group overflow-hidden rounded cursor-pointer row-span-2"
                on:click={() => openLightbox(0)}
                aria-label="Open media 1"
            >
                {#if lightboxItems[0].type === "video"}
                    <FilePreview
                        name={lightboxItems[0].filename}
                        href={lightboxItems[0].url}
                        optedIn={lightboxItems[0].optedIn}
                        thumbnail={lightboxItems[0].thumbnail}
                        sizeBytes={lightboxItems[0].sizeBytes ?? null}
                        galleryVideo
                    />
                {:else if drawnHere(lightboxItems[0])}
                    <FilePreview
                        bind:this={faces[lightboxItems[0].url]}
                        name={lightboxItems[0].filename}
                        href={lightboxItems[0].url}
                        optedIn={lightboxItems[0].optedIn}
                        thumbnail={lightboxItems[0].thumbnail}
                        sizeBytes={lightboxItems[0].sizeBytes ?? null}
                        on:ready={(event) => (previews[lightboxItems[0].url] = event.detail.picture)}
                    />
                {:else}
                    <img
                        class="w-full h-full object-cover"
                        src={lightboxItems[0].url}
                        alt={unwrapLinks($content.body)}
                        draggable="false"
                    />
                {/if}
                <div
                    class="pointer-events-none absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors"
                />
            </button>
            {#each lightboxItems.slice(1) as item, i (item.url)}
                <button
                    class="relative group overflow-hidden rounded cursor-pointer"
                    on:click={() => openLightbox(i + 1)}
                    aria-label="Open media {i + 2}"
                >
                    {#if item.type === "video"}
                        <FilePreview
                            name={item.filename}
                            href={item.url}
                            optedIn={item.optedIn}
                            thumbnail={item.thumbnail}
                            sizeBytes={item.sizeBytes ?? null}
                            galleryVideo
                        />
                    {:else if drawnHere(item)}
                        <FilePreview
                            bind:this={faces[item.url]}
                            name={item.filename}
                            href={item.url}
                            optedIn={item.optedIn}
                            thumbnail={item.thumbnail}
                            sizeBytes={item.sizeBytes ?? null}
                            on:ready={(event) => (previews[item.url] = event.detail.picture)}
                        />
                    {:else}
                        <img
                            class="w-full h-full object-cover"
                            src={item.url}
                            alt={unwrapLinks($content.body)}
                            draggable="false"
                        />
                    {/if}
                    <div
                        class="pointer-events-none absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors"
                    />
                </button>
            {/each}
        </div>
    {:else if lightboxItems.length >= 4}
        <!-- 4+ items: responsive grid, cap at 6 visible -->
        <div class="grid grid-cols-3 gap-0.5 p-1">
            {#each lightboxItems.slice(0, 6) as item, i (item.url)}
                <button
                    class="relative group overflow-hidden rounded cursor-pointer"
                    on:click={() => openLightbox(i)}
                    aria-label="Open media {i + 1}"
                >
                    {#if item.type === "video"}
                        <FilePreview
                            name={item.filename}
                            href={item.url}
                            optedIn={item.optedIn}
                            thumbnail={item.thumbnail}
                            sizeBytes={item.sizeBytes ?? null}
                            galleryVideo
                        />
                    {:else if drawnHere(item)}
                        <FilePreview
                            bind:this={faces[item.url]}
                            name={item.filename}
                            href={item.url}
                            optedIn={item.optedIn}
                            thumbnail={item.thumbnail}
                            sizeBytes={item.sizeBytes ?? null}
                            on:ready={(event) => (previews[item.url] = event.detail.picture)}
                        />
                    {:else}
                        <img
                            class="w-full h-32 object-cover"
                            src={item.url}
                            alt={unwrapLinks($content.body)}
                            draggable="false"
                        />
                    {/if}
                    <div
                        class="pointer-events-none absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors"
                    />
                    {#if lightboxItems.length > 6 && i === 5}
                        <div class="absolute inset-0 flex items-center justify-center bg-black/50">
                            <span class="text-white font-bold text-xl">+{lightboxItems.length - 6}</span>
                        </div>
                    {/if}
                </button>
            {/each}
        </div>
    {/if}

    <!-- FILE ZONE: non-image files as cards -->
    {#if docItems.length > 0 || audioItems.length > 0}
        <div class="px-1 pb-1 space-y-1">
            <!-- Document files -->
            {#each docItems as item (item.url)}
                <ViewableFileCard
                    url={item.url}
                    name={item.filename}
                    size={item.sizeBytes}
                    thumbnail={item.thumbnail}
                    optedIn={item.optedIn}
                />
            {/each}

            <!-- Audio files: the chat's own audio player, each with its title and Download -->
            {#each audioItems as item (item.url)}
                <MessageAudioFile content={audioContent(item)} galleryPosition={allItems.indexOf(item)} />
            {/each}
        </div>
    {/if}

    <!-- A file of the send that could not be fetched, beside files that could: a line that says so, never silently missing -->
    {#if (allItems.length > 0 || $content.deferredFiles) && $content.unavailable}
        <div class="px-2 pb-1 space-y-0.5" data-testid="messageGalleryUnavailable">
            {#each $content.unavailable as missing, i (i)}
                <div class="text-sm text-white/60 truncate">
                    {missing.name}: {missing.gone ? $LL.chat.file.gone() : $LL.chat.audioFile.cantLoad()}
                </div>
            {/each}
        </div>
    {/if}

    <!-- Caption/text below gallery -->
    {#if $content.body && $content.body.trim()}
        <div dir="auto" class="px-2 py-1 text-sm text-white/90">
            <EmojiWords content={$content} words={unwrapLinks($content.body)} />
        </div>
    {/if}
</div>

<Lightbox
    src={currentLightboxItem?.url}
    imagePreview={previews[currentLightboxItem?.url] ??
        (drawnHere(currentLightboxItem) ? currentLightboxItem.thumbnail : undefined)}
    alt={unwrapLinks($content.body)}
    show={showLightbox}
    thumbnails={lightboxThumbnails}
    currentIndex={lightboxIndex}
    isVideo={currentLightboxItem?.type === "video"}
    filename={currentLightboxItem?.filename}
    hasPrev={lightboxItems.length > 1}
    hasNext={lightboxItems.length > 1}
    on:close={() => (showLightbox = false)}
    on:prev={() => (lightboxIndex = (lightboxIndex - 1 + lightboxItems.length) % lightboxItems.length)}
    on:next={() => (lightboxIndex = (lightboxIndex + 1) % lightboxItems.length)}
    on:jump={(e) => (lightboxIndex = e.detail)}
/>

<style>
    /* The width of one picture in a wide chat (the mock's 420px); on a phone the bubble is narrower and the block fills it. */
    .gallery-capped {
        width: 420px;
        max-width: 100%;
    }
</style>
