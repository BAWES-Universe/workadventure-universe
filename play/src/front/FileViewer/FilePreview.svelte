<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import { locale } from "../../i18n/i18n-svelte";
    import { extensionOf } from "./fileKinds";
    import { fetchStoredFile, storedFileLink } from "./storedFile";
    import {
        allowedFile,
        byteLimit,
        cappedBlob,
        convertFile,
        detailsOf,
        queuePreview,
        reasonLabel,
        untilStill,
        type Preview,
    } from "./preview/preview";

    export let name: string;
    export let href: string | undefined = undefined;
    export let sizeBytes: number | null = null;
    export let optedIn = false;
    export let tiny = false;
    export let coverOnly = false;
    export let posterOnly = false;
    export let galleryVideo = false;
    export let thumbnail: string | undefined = undefined;
    // Only populated when Orbit explicitly identified an eligible Drive file.
    export let driveId: string | undefined = undefined;
    export let result: { botId: string; id: string } | undefined = undefined;
    const emit = createEventDispatcher<{ ready: Preview; near: void; far: void }>();
    let box: HTMLElement;
    let seen = false;
    let preview: Preview = {};
    let previous = "";
    let revision = 0;
    let video: HTMLVideoElement | undefined;
    let hovered = false;
    let videoSrc: string | undefined;
    let observer: IntersectionObserver | undefined;
    let pending: AbortController | undefined;
    let requested = false;

    function play(event: PointerEvent) {
        if (
            event.pointerType !== "mouse" ||
            !video ||
            !seen ||
            matchMedia("(prefers-reduced-motion: reduce)").matches ||
            byteLimit() < 10 * 1024 * 1024
        )
            return;
        hovered = true;
        video.muted = true;
        video.play().catch(() => {
            hovered = false;
        });
    }
    function stop() {
        hovered = false;
        video?.pause();
        if (video && video.readyState) video.currentTime = 0;
    }
    function release() {
        stop();
        pending?.abort();
        if (videoSrc) URL.revokeObjectURL(videoSrc);
        videoSrc = undefined;
        revision++;
    }
    function show(value: Preview) {
        preview = value;
        emit("ready", value);
    }
    // The containing Open button remains the only focus stop. For large files the first tap on the picture opts in.
    export function loadLarge() {
        if (preview.reason !== "large" || requested) return false;
        requested = true;
        previous = "";
        start(name, href, sizeBytes, driveId, result);
        return true;
    }
    function start(
        filename: string,
        url: string | undefined,
        size: number | null,
        id: string | undefined,
        stored: typeof result
    ) {
        const identity = JSON.stringify([filename, url, id, stored]);
        if (previous === identity) return;
        if (previous) requested = false;
        previous = identity;
        release();
        const token = revision;
        if (!url && !stored) {
            show({});
            return;
        }
        if (size === 0) {
            show({ reason: "empty" });
            return;
        }
        const limit = requested || optedIn ? Number.MAX_SAFE_INTEGER : byteLimit();
        if (size !== null && size > limit) {
            show({ reason: "large" });
            return;
        }
        preview = {};
        const controller = new AbortController();
        pending = controller;
        const current = () => token === revision && seen;
        const movie = /\.(mp4|webm|mov|m4v)$/i.test(filename) && !posterOnly && !tiny;
        const draw = async (): Promise<Preview> => {
            const timeout = setTimeout(() => controller.abort(), 30000);
            try {
                let blob: Blob | undefined;
                if (stored) {
                    const { botApiService } = await import("../external-modules/bots/services/BotApiService");
                    blob = await botApiService.getBrickResult(stored.botId, stored.id, controller.signal);
                } else if (url) {
                    const uploader = url.startsWith("blob:")
                        ? undefined
                        : (await import("../Enum/EnvironmentVariable")).UPLOADER_URL;
                    // A file at its storage's own address is shown but cannot be read there: the file server reads it for us.
                    const address = allowedFile(url, uploader, window.location.href)
                        ? url
                        : storedFileLink(url, uploader);
                    if (!address) return { reason: "unknown" };
                    // Only the uploader's canonical chat-file path redirects to a managed storage bucket.
                    const bucket = /^\/chat-file\/[^/]+\/[a-f\d-]+\.[a-z\d]+$/i.test(
                        new URL(address, window.location.href).pathname
                    );
                    const response = await fetchStoredFile(address, {
                        signal: controller.signal,
                        redirect: bucket ? "follow" : "error",
                    });
                    // The file server answers only for its own files, so anything else it refuses is just a link.
                    if (!response.ok) return { reason: address.includes("/stored-file?link=") ? "unknown" : "damaged" };
                    blob = await cappedBlob(response, limit);
                }
                if (!blob || blob.size > limit) return { reason: "large" };
                if (!current()) return {};
                const { renderFile } = await import("./preview/render");
                await untilStill(current);
                if (!current()) return {};
                const answer = await renderFile(
                    new File([blob], filename, { type: blob.type }),
                    id ? (file) => convertFile(file, { driveId: id }, controller.signal) : undefined
                );
                if (movie && current() && answer.picture) videoSrc = URL.createObjectURL(blob);
                return answer;
            } finally {
                clearTimeout(timeout);
            }
        };
        queuePreview(movie ? undefined : identity, current, draw)
            .then((value) => {
                if (token !== revision) return;
                if (!value.picture && !value.reason) {
                    previous = "";
                    return;
                }
                show(value);
            })
            .catch(() => {
                if (token === revision) show({ reason: "damaged" });
            });
    }
    $: if (seen) start(name, href, sizeBytes, driveId, result);
    // Only the sender can ask for a converted page in a chat. Their raster takes precedence over extracted words.
    $: preferSender = /\.(doc|ppt|odt|odp|rtf)$/i.test(name) || preview.extracted;
    $: picture = coverOnly ? preview.cover : preferSender ? thumbnail ?? preview.picture : preview.picture ?? thumbnail;
    $: hint = preview.reason ? reasonLabel(preview.reason, $locale) : "";
    $: badge = extensionOf(name).slice(0, 5).toUpperCase();
    onMount(() => {
        const visit = (visible: boolean) => {
            seen = visible;
            if (visible) emit("near");
            else {
                stop();
                if (!preview.picture) {
                    previous = "";
                    release();
                }
                emit("far");
            }
        };
        if (typeof IntersectionObserver === "undefined") visit(true);
        else {
            observer = new IntersectionObserver(([entry]) => visit(entry.isIntersecting), { rootMargin: "160px" });
            observer.observe(box);
        }
        return () => {
            observer?.disconnect();
            release();
        };
    });
</script>

<span
    bind:this={box}
    class="file-preview"
    class:tiny
    class:coverOnly
    class:posterOnly
    data-testid="filePreview"
    title={hint || detailsOf(name, preview, $locale)}
    on:pointerenter={play}
    on:pointerleave={stop}
>
    {#if picture}
        <img alt="" src={picture} draggable="false" loading="lazy" width="740" height="444" />
        {#if videoSrc}<video
                class:visible={hovered}
                src={videoSrc}
                muted
                playsinline
                preload="none"
                bind:this={video}
                poster={picture}
            />{/if}
    {/if}
    {#if galleryVideo && !hovered && !hint}
        <span class="hint" aria-hidden="true">▶ {preview.duration ? detailsOf(name, preview, $locale) : ""}</span>
    {/if}
    {#if tiny && !coverOnly && (!picture || /^(pdf|docx?|txt|md|json|xlsx?|ods|csv)$/i.test(badge))}
        <small>{badge}</small>
    {:else if !tiny && hint && (!picture || preview.reason === "large")}
        <span class="hint">{hint}</span>
    {/if}
</span>

<style>
    .file-preview {
        position: relative;
        display: grid;
        place-items: center;
        width: 100%;
        aspect-ratio: 5/3;
        overflow: hidden;
        border-radius: 12px;
        background: #252137;
        color: #efebfa;
        isolation: isolate;
    }
    .file-preview.tiny {
        width: 40px;
        height: 40px;
        flex-shrink: 0;
        border-radius: 8px;
    }
    .file-preview.posterOnly,
    .file-preview.coverOnly:not(:has(img)) {
        position: absolute;
        visibility: hidden;
        inset: 0;
        pointer-events: none;
    }
    img,
    video {
        position: absolute;
        width: 100%;
        height: 100%;
        object-fit: contain;
        pointer-events: none;
    }
    .tiny img {
        object-fit: cover;
    }
    video {
        opacity: 0;
    }
    video.visible {
        opacity: 1;
    }
    small,
    .hint {
        z-index: 1;
        font-size: 12px;
        font-weight: 500;
        line-height: 1.4;
        text-align: center;
        padding: 3px 7px;
        background: #252137e8;
        border-radius: 6px;
    }
    small {
        position: absolute;
        bottom: 0;
        font-size: 9px;
        font-weight: 700;
        padding: 1px 3px;
    }
</style>
