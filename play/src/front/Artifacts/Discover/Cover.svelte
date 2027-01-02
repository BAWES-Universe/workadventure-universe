<script lang="ts">
    import type { ArtifactChat } from "../ArtifactApi";
    import type { Preview, PreviewItem } from "../cardPreview";
    import { previewMotion } from "../previewMotion";
    import type { Format } from "./api";

    export let item: PreviewItem;
    export let format: Format;
    export let compact = false;
    export let chat: ArtifactChat | undefined = undefined;
    export let chatCard = false;
    export let passive = false;
    export let chatRow = false;
    export let blocked = false;
    export let date: string | undefined = undefined;
    export let newer = false;

    let shown: Preview = {};
    /** A picture that would not load: not tried, nor its place opened, each time the card is back on screen. */
    let broken: string | undefined;
    /** The page and version `shown` is about. */
    let shownFor: string | undefined;
    function watch(node: HTMLElement, initial: PreviewItem) {
        function start(value: PreviewItem) {
            // A chat can render ordinary links without initializing the artifact client.
            // Keep the slot quiet until this specific card is mounted and ready to ask.
            let disposed = false;
            let stopWatching: (() => void) | undefined;
            const page = value.subjectId + ":" + value.version;
            // A chat card asked again about the same page and version keeps its picture, place, date and line meanwhile
            const kept: Preview | undefined =
                page === shownFor && !value.pictures && !value.listingId && !value.team
                    ? { ...shown, createdAt: date, newer }
                    : undefined;
            shownFor = page;
            if (!kept) {
                shown = {};
                date = undefined;
                newer = false;
            }
            void import("../cardPreview")
                .then(({ watchPreview }) => {
                    if (disposed) return;
                    const show = (answer: Preview) => {
                        shown =
                            answer.card && answer.card === broken
                                ? { createdAt: answer.createdAt, none: true }
                                : answer;
                        date = answer.createdAt;
                        newer = answer.newer === true;
                    };
                    const template = format === "brick_template";
                    stopWatching = watchPreview(node, value, chat, template, show, kept);
                })
                .catch(() => undefined);
            return () => {
                disposed = true;
                stopWatching?.();
            };
        }
        let stop = start(initial);
        return {
            update(value: PreviewItem) {
                stop();
                stop = start(value);
            },
            destroy: () => stop(),
        };
    }
</script>

<span
    use:watch={item}
    use:previewMotion={{
        key: item.subjectId + ":" + item.version,
        clip: blocked ? undefined : shown.clip,
        chat: chatCard || chatRow,
        passive,
    }}
    class="cover"
    class:compact
    class:chat={chatCard}
    class:center={format === "app"}
    class:blocked
    class:none={chatCard && shown.none}
    aria-hidden="true"
>
    {#if shown.card && !blocked}
        <img
            src={shown.card}
            alt=""
            width="740"
            height="444"
            loading="lazy"
            decoding="async"
            draggable="false"
            referrerpolicy="no-referrer"
            data-testid={chatCard ? "artifactCardPicture" : "previewPicture"}
            on:error={() => {
                broken = shown.card;
                shown = { none: true };
            }}
        />
        {#if shown.clip && !passive}
            <video muted playsinline preload="none" width="480" height="288" />
        {/if}
    {/if}
</span>

<style>
    .cover {
        display: block;
        width: 100%;
        aspect-ratio: 5 / 3;
        position: relative;
        overflow: hidden;
        border-radius: 12px;
        background: #ffffff0a;
        box-shadow: inset 0 0 0 1px #ffffff17;
    }
    .compact {
        border-radius: 8px;
    }
    .chat {
        border-radius: 0;
    }
    .blocked {
        display: none;
    }
    /* Still laid out, so it is seen coming back on screen and asks again. */
    .none {
        height: 0;
        aspect-ratio: auto;
        box-shadow: none;
    }
    video,
    img {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        object-position: center top;
        pointer-events: none;
    }
    video {
        opacity: 0;
        object-position: center;
        transition: opacity 0.2s;
    }
    :global([data-playing]) video {
        opacity: 1;
    }
    :global([data-preview-button="list"]) {
        touch-action: manipulation;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
        transition: transform 0.18s;
    }
    :global([data-preview-button="list"][data-looking]) {
        position: relative;
        z-index: 2;
        outline: 2px solid var(--wa-color-primary, #a78bfa);
    }
    @media (prefers-reduced-motion: no-preference) {
        :global([data-preview-button="list"][data-looking]) {
            transform: scale(1.045);
        }
    }
    .center img {
        object-position: center;
    }
</style>
