<script lang="ts">
    import { getContext, onDestroy } from "svelte";
    import LL from "../../../../../i18n/i18n-svelte";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import { bytesMatchKind, formatFileSize } from "../../../../FileViewer/fileKinds";
    import { MAX_PAGE_BYTES, PAGE_AUTO_BYTES, PAGE_SANDBOX, pageFrameDocument } from "../../../../FileViewer/htmlPage";
    import {
        openChatFileInNewTab,
        openChatFileInViewer,
        openFileViewerKeys,
    } from "../../../../FileViewer/openFileViewer";
    import { decodeText } from "../../../../FileViewer/textFiles";
    import { MESSAGE_SENDER_CONTEXT, type MessageSenderInfo } from "./messageSenderContext";
    import ViewableFileCard from "./ViewableFileCard.svelte";
    import { IconMaximize, IconCode, IconDownload, IconFileTypeHtml } from "@wa-icons";

    /**
     * A web page file in the chat. A small one runs by itself, in the same locked box as the window's (htmlPage.ts). A
     * big one says its size and waits for a tap.
     */

    /** Where the chat reads the file from: missing while it is held back or on its way. */
    export let url: string | undefined;
    export let name: string;
    export let deferred: ChatMessageContent["deferred"] = undefined;
    /** The person already asked for this file (the chat was holding it back). */
    export let asked: boolean | undefined = false;

    const sender = getContext<MessageSenderInfo | undefined>(MESSAGE_SENDER_CONTEXT);

    let size: number | undefined;
    let srcdoc: string | undefined;
    /** Read, or announced by its server, as bigger than a page that runs by itself. */
    let large = false;
    /** Not something to show as a page (unreadable, or not text): the plain file card. */
    let plain = false;
    let tapped = false;
    /** Nothing is read or run until the card is about to be on screen. */
    let near = false;
    let abort: AbortController | undefined;
    let reading: string | undefined;
    /** The page is in its frame: it is not read again, whatever changes. */
    let running = false;

    $: wanted = asked === true || tapped;
    $: if (near && url) read(url, wanted).catch((error) => console.error(error));
    $: shownSize = size ?? deferred?.size;
    $: kindWords = $LL.chat.fileViewer.webPageFile();
    $: line = shownSize === undefined ? kindWords : `${kindWords} · ${formatFileSize(shownSize)}`;
    $: waiting = !srcdoc && (deferred !== undefined || large || wanted);
    $: isOpen = url !== undefined && $openFileViewerKeys.has(`chat:${url}`);

    async function read(address: string, everything: boolean): Promise<void> {
        const key = `${everything}:${address}`;
        if (reading === key || running) return;
        reading = key;
        abort?.abort();
        const mine = new AbortController();
        abort = mine;
        try {
            const response = await fetch(address, { signal: mine.signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            // Nearby chat's files are on a server: a big one is left there until asked for.
            const announced = Number(response.headers.get("content-length") ?? Number.NaN);
            if (!everything && announced > PAGE_AUTO_BYTES) {
                size = announced;
                large = true;
                mine.abort();
                return;
            }
            const blob = await response.blob();
            if (mine.signal.aborted) return;
            size = blob.size;
            if (blob.size > MAX_PAGE_BYTES) {
                plain = true;
                return;
            }
            // The sender's word on the size can be wrong: the real one decides.
            if (!everything && blob.size > PAGE_AUTO_BYTES) {
                large = true;
                return;
            }
            const bytes = await blob.arrayBuffer();
            if (mine.signal.aborted) return;
            if (!bytesMatchKind("code", name, new Uint8Array(bytes))) {
                plain = true;
                return;
            }
            srcdoc = pageFrameDocument(decodeText(new Uint8Array(bytes), bytes.byteLength).text);
            // Only one read reaches here: a newer one aborts this one first.
            // eslint-disable-next-line require-atomic-updates
            running = true;
        } catch (error) {
            if (mine.signal.aborted) return;
            console.warn("Could not read a web page file", error);
            plain = true;
        }
    }

    function load(): void {
        tapped = true;
        deferred?.load();
    }

    function whenNear(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") {
            near = true;
            return {};
        }
        const observer = new IntersectionObserver(
            (entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                near = true;
                observer.disconnect();
            },
            { rootMargin: "200px" }
        );
        observer.observe(node);
        return { destroy: () => observer.disconnect() };
    }

    function open(showCode: boolean): void {
        if (url === undefined) return;
        openChatFileInViewer({ url, name, senderName: sender?.name, sentByMe: sender?.isMine, showCode });
    }

    function onNameClick(event: MouseEvent): void {
        if (event.button !== 0 || url === undefined) return;
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) openChatFileInNewTab({ url, name });
        else open(false);
    }

    onDestroy(() => abort?.abort());
</script>

{#if plain && url}
    <ViewableFileCard {url} {name} />
{:else}
    <div class="page-card" class:open={isOpen} use:whenNear data-testid="pageCard">
        <div class="preview" class:running={srcdoc !== undefined}>
            {#if srcdoc}
                <iframe
                    title={name}
                    {srcdoc}
                    sandbox={PAGE_SANDBOX}
                    referrerpolicy="no-referrer"
                    allow=""
                    data-testid="pageCardFrame"
                />
            {:else if waiting}
                <button
                    type="button"
                    class="load"
                    on:click={load}
                    disabled={wanted}
                    aria-busy={wanted}
                    data-testid="pageCardLoad"
                >
                    <IconDownload font-size="18" />
                    {shownSize === undefined
                        ? $LL.chat.fileViewer.download()
                        : $LL.chat.fileViewer.loadSize({ size: formatFileSize(shownSize) })}
                </button>
                <p>
                    {wanted
                        ? $LL.chat.loader()
                        : deferred
                        ? $LL.chat.fileViewer.notDownloaded()
                        : $LL.chat.fileViewer.largeFile()}
                </p>
            {:else}
                <p>{$LL.chat.loader()}</p>
            {/if}
        </div>
        <div class="foot">
            {#if url}
                <a
                    class="about"
                    href={url}
                    download={name}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={$LL.chat.fileViewer.openFile({ name })}
                    on:click={onNameClick}
                >
                    <div class="name">{name}</div>
                    <div class="sub"><IconFileTypeHtml font-size="14" />{line}</div>
                </a>
            {:else}
                <div class="about">
                    <div class="name">{name}</div>
                    <div class="sub"><IconFileTypeHtml font-size="14" />{line}</div>
                </div>
            {/if}
            {#if srcdoc && url}
                <button
                    type="button"
                    class="round"
                    title={$LL.chat.artifacts.code()}
                    aria-label={$LL.chat.artifacts.code()}
                    on:click={() => open(true)}
                    data-testid="pageCardCode"
                >
                    <IconCode font-size="18" />
                </button>
                <button
                    type="button"
                    class="round"
                    title={$LL.chat.fileViewer.openFile({ name })}
                    aria-label={$LL.chat.fileViewer.openFile({ name })}
                    on:click={() => open(false)}
                    data-testid="pageCardOpen"
                >
                    <IconMaximize font-size="18" />
                </button>
            {/if}
        </div>
    </div>
{/if}

<style>
    .page-card {
        width: 20rem;
        max-width: 100%;
        overflow: hidden;
        border-radius: 16px;
        border: 1px solid rgba(185, 166, 255, 0.28);
        background: #211e30;
    }

    .page-card.open {
        outline: 2px solid #b9a6ff;
        outline-offset: -2px;
    }

    .preview {
        height: 10.5rem;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8px;
        padding: 0 12px;
        text-align: center;
        background: linear-gradient(135deg, #2e2745, #211e30);
    }

    .preview.running {
        padding: 0;
        background: #fff;
    }

    iframe {
        display: block;
        width: 100%;
        height: 100%;
        border: 0;
    }

    p {
        margin: 0;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.6);
    }

    .load {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 44px;
        padding: 0 22px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(90deg, #8629fe, #4156f6);
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    }

    .load:disabled {
        opacity: 0.6;
        cursor: default;
    }

    .foot {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 12px 10px 14px;
    }

    .about {
        flex: 1;
        min-width: 0;
        color: inherit;
        text-decoration: none;
    }

    .name {
        font-size: 14px;
        font-weight: 600;
        color: rgba(255, 255, 255, 0.95);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .sub {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 2px;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.55);
    }

    .round {
        flex: none;
        width: 40px;
        height: 40px;
        padding: 0;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: rgba(255, 255, 255, 0.04);
        color: #fff;
        display: grid;
        place-items: center;
        cursor: pointer;
    }

    .round:hover {
        background: rgba(255, 255, 255, 0.1);
    }

    @media (pointer: coarse) {
        .round {
            width: 44px;
            height: 44px;
        }
    }
</style>
