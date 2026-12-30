<script lang="ts">
    import type { ArtifactChat } from "../ArtifactApi";
    import type { Preview, PreviewItem } from "../cardPreview";
    import type { Format } from "./api";

    export let item: PreviewItem;
    export let format: Format;
    export let compact = false;
    export let chat: ArtifactChat | undefined = undefined;
    export let chatCard = false;
    export let blocked = false;
    export let date: string | undefined = undefined;

    let shown: Preview = {};
    function watch(node: HTMLElement, initial: PreviewItem) {
        function start(value: PreviewItem) {
            // A chat can render ordinary links without initializing the artifact client.
            // Keep the slot quiet until this specific card is mounted and ready to ask.
            let disposed = false;
            let stopWatching: (() => void) | undefined;
            shown = {};
            date = undefined;
            void import("../cardPreview")
                .then(({ watchPreview }) => {
                    if (disposed) return;
                    stopWatching = watchPreview(node, value, chat, format === "brick_template", (answer) => {
                        shown = answer;
                        date = answer.createdAt;
                    });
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
    class="cover"
    class:compact
    class:chat={chatCard}
    class:center={format === "app"}
    class:blocked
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
            on:error={() => (shown = {})}
        />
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
    img {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        object-position: center top;
        pointer-events: none;
    }
    .center img {
        object-position: center;
    }
</style>
