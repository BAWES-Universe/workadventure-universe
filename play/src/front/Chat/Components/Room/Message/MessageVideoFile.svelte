<script lang="ts">
    import type { Readable } from "svelte/store";
    import FilePreview from "../../../../FileViewer/FilePreview.svelte";
    import { byteLimit } from "../../../../FileViewer/preview/preview";
    import EmojiWords from "../../../../Components/EmojiPicker/EmojiWords.svelte";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import { singlePlayback } from "../../../../Utils/SinglePlayback";
    import { unwrapLinks } from "../../../LinkPreview/ChatLinks";
    import { getMediaCaption } from "../MessageActions/messageActions";

    export let content: Readable<ChatMessageContent>;
    let poster: string | undefined;
    let player: HTMLVideoElement;
    let hover = false;
    let muted = false;
    function stop() {
        if (!hover) return;
        hover = false;
        if (player.paused) paused();
        player.pause();
        player.currentTime = 0;
        player.muted = muted;
    }
    // Its "play" is told after the fact, so the mark is only taken off once it has stopped
    function paused() {
        if (!hover) delete player.dataset.peek;
    }
    function play(event: PointerEvent) {
        if (
            !poster ||
            !player.paused ||
            player.currentTime > 0 ||
            event.pointerType !== "mouse" ||
            matchMedia("(prefers-reduced-motion:reduce)").matches ||
            byteLimit() < 10 * 1024 * 1024
        )
            return;
        hover = true;
        muted = player.muted;
        player.dataset.peek = "";
        player.muted = true;
        player.play().catch(stop);
    }

    // The file name a Matrix video carries as its body is not a caption.
    $: caption = getMediaCaption($content);
</script>

{#if $content.url !== undefined}
    <div class="relative">
        <FilePreview
            optedIn={$content.requestedFile}
            posterOnly
            name={$content.filename ?? "video.mp4"}
            href={$content.url}
            on:ready={(event) => (poster = event.detail.picture)}
        />
        <!-- svelte-ignore a11y-media-has-caption -->
        <video
            bind:this={player}
            controls
            use:singlePlayback
            preload="none"
            on:pointerenter={play}
            on:pointerleave={stop}
            on:pointerdown={stop}
            on:pause={paused}
            poster={poster ?? $content.thumbnail}
            class="w-full block rounded aspect-[5/3]"
        >
            <source src={$content.url} />
        </video>
    </div>
{/if}

{#if caption}
    <div class="px-2 py-1 text-sm text-white/90"><EmojiWords content={$content} words={unwrapLinks(caption)} /></div>
{/if}
