<script lang="ts">
    import { getContext, onDestroy } from "svelte";
    import { readable } from "svelte/store";
    import LL from "../../../../../i18n/i18n-svelte";
    import type { ChatMessageContent } from "../../../Connection/ChatConnection";
    import { artifactBadge, artifactKindName } from "../../../../Artifacts/artifactBadge";
    import ChatCardButton from "../../../../Artifacts/ChatCardButton.svelte";
    import { bytesMatchKind, formatFileSize } from "../../../../FileViewer/fileKinds";
    import {
        PAGE_AUTO_BYTES,
        PAGE_SANDBOX,
        PAGE_USED,
        pageFrameDocument,
        titleOfPage,
    } from "../../../../FileViewer/htmlPage";
    import { MB, fileLimits } from "../../../../FileViewer/FileLimits";
    import {
        openChatFileInNewTab,
        openChatFileInViewer,
        openFileViewerKeys,
    } from "../../../../FileViewer/openFileViewer";
    import { keepTyping } from "../../../../FileViewer/keepTyping";
    import { fetchStoredFile } from "../../../../FileViewer/storedFile";
    import { isOurFile } from "../../../../FileViewer/ownFiles";
    import { holdPage, isPageHeld, releasePage, runningPage, settlePage } from "../../../../FileViewer/pageRuns";
    import {
        closePage,
        onPageSlotFree,
        pageChanges,
        pagesChanged,
        pageToAskAbout,
        pageToClose,
        takePageSlot,
        type PageSlot,
    } from "../../../../FileViewer/pageSlots";
    import { decodeText } from "../../../../FileViewer/textFiles";
    import { senderBlocked } from "../../../Services/ChatBlockSync";
    import { MESSAGE_SENDER_CONTEXT, type MessageSenderInfo } from "./messageSenderContext";
    import ClosePageDialog from "./ClosePageDialog.svelte";
    import ViewableFileCard from "./ViewableFileCard.svelte";
    import { IconCode, IconDownload, IconFileTypeHtml, IconMaximize, IconPlayerStop } from "@wa-icons";

    /**
     * A web page file in the chat. A small one runs by itself, in the same locked box as the window's (htmlPage.ts). A
     * big one says its size and waits for a tap. So does one that was stopped or that the game did not close normally
     * around (pageRuns.ts), one whose sender you blocked, one whose nearby file is not on our uploader, and one over a
     * phone's limit (pageSlots.ts). A page well out of view is let go, and starts again when it is back, unless the
     * person has used it: that one stays, and is closed for another only if they say so. Leaving the chat closes all.
     *
     * A Brick's page, in any chat, is shown like an artifact instead: a small card that opens it in the window,
     * running. Nothing of a Brick's runs or asks an outside site for anything before that tap.
     */

    /** Where the chat reads the file from: missing while it is held back or on its way. */
    export let url: string | undefined;
    export let name: string;
    export let deferred: ChatMessageContent["deferred"] = undefined;
    /** The person already asked for this file (the chat was holding it back). */
    export let asked: boolean | undefined = false;

    /** How long a page stays running after its card has left the view. */
    const LINGER_MS = 10_000;

    const sender = getContext<MessageSenderInfo | undefined>(MESSAGE_SENDER_CONTEXT);
    const theirs = sender && !sender.isMine ? sender : undefined;
    const from = theirs ? theirs.uuid ?? theirs.chatId : undefined;
    const brickPage = theirs?.brick === true || theirs?.brickDirect === true;
    const blocked = theirs ? senderBlocked(theirs.chatId, theirs.uuid) : readable(false);

    let size: number | undefined;
    let srcdoc: string | undefined;
    /** Read, or announced by its server, as bigger than a page that runs by itself. */
    let large = false;
    /** Not something to show as a page (unreadable, or not text): the plain file card. */
    let plain = false;
    let tapped = false;
    /** Why it waits for a tap, when not for its size. */
    let pause: "stopped" | "blocked" | "elsewhere" | "crowded" | undefined;
    let wasBlocked = false;
    let inView = false;
    /** Gave its place to another page while out of view: it starts again when it is back. */
    let evicted = false;
    let release: (() => void) | undefined;
    /** Nothing is read or run until the card is about to be on screen. */
    let near = false;
    let abort: AbortController | undefined;
    let reading: string | undefined;
    /** The page is in its frame: it is not read again, whatever changes. */
    let running = false;
    let done: (() => void) | undefined;
    /** What a Brick's page calls itself. */
    let pageTitle: string | undefined;

    let frame: HTMLIFrameElement | undefined;
    /** When the person last did something in the running page. */
    let usedAt: number | undefined;
    /** The page they are asked about closing, to run this one. */
    let asking: PageSlot | undefined;

    // Before `held`: a block sets `pause`, and what reads it has to run after.
    $: onBlock($blocked);
    $: held = pause !== undefined;
    $: wanted = asked === true || tapped;
    $: if (near && url) read(url, wanted).catch((error) => console.error(error));
    $: shownSize = size ?? deferred?.size;
    $: kindWords = $LL.chat.fileViewer.webPageFile();
    $: line =
        shownSize === undefined
            ? kindWords
            : `${kindWords} · \u2066${formatFileSize(shownSize).replace(" ", "\u00a0")}\u2069`;
    /** Held back by the chat: not downloaded yet. */
    $: notHere = url === undefined && deferred !== undefined;
    $: waiting = !srcdoc && (held || notHere || large || wanted);
    // A held-back file is on its way only while the chat says so: one that did not come can be asked for again.
    $: busy = !held && (notHere ? asked === true : wanted);
    /** What the window opens: a file the chat holds back is fetched by the window. A Brick's card keeps that address
        once the file is downloaded, so an open window stays this card's and a tap does not open a second one. */
    $: address = brickPage ? deferred?.address ?? url : url;
    $: isOpen = address !== undefined && $openFileViewerKeys.has(`chat:${address}`);

    const keyOf = () => sender?.messageId ?? `${name}|${size}`;

    const slot: PageSlot = {
        inView: () => inView,
        usedAt: () => usedAt,
        name: () => name,
        evict: () => {
            tapped = false;
            unload();
            if (inView) pause = "crowded";
            else evicted = true;
        },
    };

    function resume(): void {
        reading = undefined;
        if (near && url) read(url, asked === true || tapped).catch((error) => console.error(error));
    }

    /** A block stops a running page; lifting it lets the page run by itself again. */
    function onBlock(isBlocked: boolean): void {
        if (isBlocked === wasBlocked) return;
        wasBlocked = isBlocked;
        if (isBlocked) {
            pause = "blocked";
            asking = undefined;
            tapped = false;
            unload();
        } else if (pause === "blocked") {
            pause = undefined;
            resume();
        }
    }

    const stopWaiting = onPageSlotFree(() => {
        if (pause !== "crowded" || !inView) return;
        pause = undefined;
        resume();
    });

    /** Only the size and the title of a Brick's page are read for its card: that runs nothing and loads nothing. */
    async function readForCard(address: string): Promise<void> {
        if (reading === address) return;
        reading = address;
        abort?.abort();
        const stop = new AbortController();
        abort = stop;
        try {
            // Nearby chat's files are on a server: one that is not ours, or a big one, is left there until the tap.
            if (theirs?.nearby && !(await isOurFile(address))) return;
            if (stop.signal.aborted) return;
            const response = await fetchStoredFile(address, { signal: stop.signal });
            if (stop.signal.aborted) return;
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const announced = Number(response.headers.get("content-length") ?? Number.NaN);
            if (announced > PAGE_AUTO_BYTES) {
                size = announced;
                stop.abort();
                return;
            }
            const blob = await response.blob();
            if (stop.signal.aborted) return;
            size = blob.size;
            if (blob.size > PAGE_AUTO_BYTES) return;
            const bytes = new Uint8Array(await blob.arrayBuffer());
            if (stop.signal.aborted) return;
            if (!bytesMatchKind("code", name, bytes)) {
                plain = true;
                return;
            }
            pageTitle = titleOfPage(decodeText(bytes, bytes.byteLength).text);
        } catch (error) {
            if (stop.signal.aborted) return;
            // The card still opens the file, and the window says so if it cannot be read.
            console.warn("Could not read a web page file", error);
        }
    }

    async function read(address: string, everything: boolean): Promise<void> {
        if (brickPage) return readForCard(address);
        const key = `${everything}:${address}`;
        if (reading === key || running || (pause && !tapped)) return;
        reading = key;
        abort?.abort();
        const mine = new AbortController();
        abort = mine;
        try {
            if (!everything && theirs?.nearby) {
                const ours = await isOurFile(address);
                if (mine.signal.aborted) return;
                if (!ours) {
                    // eslint-disable-next-line require-atomic-updates
                    pause = "elsewhere";
                    return;
                }
            }
            const response = await fetchStoredFile(address, { signal: mine.signal });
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
            // Past the viewer's own limit for any file, a page is not drawn at all.
            if (blob.size > fileLimits.previewMb * MB) {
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
            if (!tapped) {
                await settlePage(keyOf(), from);
                if (mine.signal.aborted) return;
                if (isPageHeld(keyOf(), from)) {
                    // eslint-disable-next-line require-atomic-updates
                    pause = "stopped";
                    return;
                }
            }
            const page = pageFrameDocument(decodeText(new Uint8Array(bytes), bytes.byteLength).text);
            release = takePageSlot(slot, tapped);
            if (!release) {
                // eslint-disable-next-line require-atomic-updates
                pause = "crowded";
                // eslint-disable-next-line require-atomic-updates
                reading = undefined;
                // A tap on Run finds no place only when every page running has been used.
                if (tapped) {
                    asking = pageToAskAbout();
                    tapped = false;
                }
                return;
            }
            // Noted before the frame draws, so a page that freezes the game is known at the next start.
            done = runningPage(keyOf(), from);
            // Only one read reaches here: a newer one aborts this one first.
            // eslint-disable-next-line require-atomic-updates
            running = true;
            srcdoc = page;
        } catch (error) {
            if (mine.signal.aborted) return;
            console.warn("Could not read a web page file", error);
            plain = true;
        }
    }

    function load(): void {
        // A file the chat holds back says itself that it was asked for, and asks again if it did not come.
        if (notHere) {
            if (pause) {
                pause = undefined;
                tapped = true;
            }
            deferred?.load();
            return;
        }
        tapped = true;
        if (!pause) return;
        pause = undefined;
        releasePage(keyOf(), from);
        reading = undefined;
        if (url) read(url, true).catch((error) => console.error(error));
    }

    /** The page a tap on Run would close, as it stands after the last change. */
    $: closing = $pageChanges >= 0 && pause === "crowded" ? pageToClose(slot)?.name() : undefined;

    function closeAndRun(): void {
        if (asking) closePage(asking);
        asking = undefined;
        pause = undefined;
        tapped = true;
        reading = undefined;
        if (url) read(url, true).catch((error) => console.error(error));
    }

    function onPageMessage(event: MessageEvent): void {
        if (event.data !== PAGE_USED || !frame || event.source !== frame.contentWindow) return;
        usedAt = Date.now();
        pagesChanged();
    }

    /** The frame goes, and with it everything the page was doing. */
    function unload(): void {
        abort?.abort();
        done?.();
        done = undefined;
        srcdoc = undefined;
        usedAt = undefined;
        running = false;
        reading = undefined;
        release?.();
        release = undefined;
    }

    function stop(): void {
        holdPage(keyOf());
        pause = "stopped";
        tapped = false;
        unload();
    }

    function whenNear(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") {
            inView = true;
            near = true;
            return {};
        }
        let leaving: ReturnType<typeof setTimeout> | undefined;
        const observer = new IntersectionObserver((entries) => {
            const seen = entries[entries.length - 1].isIntersecting;
            clearTimeout(leaving);
            inView = seen;
            pagesChanged();
            if (seen) {
                near = true;
                if (evicted || pause === "crowded") {
                    evicted = false;
                    // Only the wait for a place ends here: a stop or a block still holds.
                    if (pause === "crowded") pause = undefined;
                    resume();
                }
            } else if (near)
                leaving = setTimeout(() => {
                    // A page the person used is not let go behind their back.
                    if (usedAt !== undefined) return;
                    near = false;
                    unload();
                }, LINGER_MS);
        });
        observer.observe(node);
        return {
            destroy: () => {
                clearTimeout(leaving);
                observer.disconnect();
            },
        };
    }

    /** The words of an artifact's card. The size shows only where it helps before the tap. */
    function brickLine(maker: string | undefined, bytes: number | undefined): string {
        if (maker === undefined) return kindWords;
        const by = $LL.chat.artifacts.cardBy({
            kind: artifactKindName("page", $LL),
            by: $LL.chat.artifacts.by({ maker }),
        });
        if (bytes === undefined || (url !== undefined && bytes <= PAGE_AUTO_BYTES)) return by;
        return `${by} · \u2066${formatFileSize(bytes).replace(" ", "\u00a0")}\u2069`;
    }

    function openBrickPage(): void {
        if (address === undefined) return;
        const card = { title: pageTitle ?? name, badge: artifactBadge("page", $LL) };
        openChatFileInViewer({ url: address, name, card, senderName: sender?.name, sentByMe: false });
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

    onDestroy(() => {
        stopWaiting();
        unload();
    });
</script>

<svelte:window on:message={onPageMessage} />

{#if asking}
    <ClosePageDialog closing={asking.name()} running={name} on:keep={() => (asking = undefined)} on:run={closeAndRun} />
{/if}

{#if plain && url}
    <ViewableFileCard {url} {name} />
{:else if brickPage}
    <div class="brick-page" use:whenNear data-testid="brickPageCard">
        <ChatCardButton
            title={pageTitle ?? name}
            sub={address === undefined ? $LL.chat.loader() : brickLine(sender?.name, shownSize)}
            ariaLabel={$LL.chat.fileViewer.openFile({ name: pageTitle ?? name })}
            open={isOpen}
            disabled={address === undefined}
            testid="brickPageOpen"
            on:click={openBrickPage}
        />
    </div>
{:else}
    <div class="page-card" class:open={isOpen} use:whenNear data-testid="pageCard">
        <div class="preview" class:running={srcdoc !== undefined}>
            {#if srcdoc}
                <iframe
                    bind:this={frame}
                    title={name}
                    {srcdoc}
                    sandbox={PAGE_SANDBOX}
                    referrerpolicy="no-referrer"
                    allow=""
                    data-testid="pageCardFrame"
                    use:keepTyping
                />
            {:else if waiting}
                <button
                    type="button"
                    class="load"
                    on:click={load}
                    disabled={busy}
                    aria-busy={busy}
                    data-testid="pageCardLoad"
                >
                    {#if held}
                        {$LL.chat.fileViewer.run()}
                    {:else}
                        <IconDownload font-size="18" />
                        {shownSize === undefined
                            ? $LL.chat.fileViewer.download()
                            : $LL.chat.fileViewer.loadSize({ size: formatFileSize(shownSize) })}
                    {/if}
                </button>
                {#if busy}
                    <p>{$LL.chat.loader()}</p>
                {:else if pause === "crowded"}
                    {#if closing}
                        <p data-testid="pageCardCrowded">{$LL.chat.fileViewer.pagesFull({ name: closing })}</p>
                    {/if}
                {:else if !held}
                    <p>{notHere ? $LL.chat.fileViewer.notDownloaded() : $LL.chat.fileViewer.largeFile()}</p>
                {/if}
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
            {#if (srcdoc || held) && url}
                {#if srcdoc}
                    <button
                        type="button"
                        class="round"
                        title={$LL.chat.fileViewer.stop()}
                        aria-label={$LL.chat.fileViewer.stop()}
                        on:click={stop}
                        data-testid="pageCardStop"
                    >
                        <IconPlayerStop font-size="18" />
                    </button>
                {/if}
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
    /* The same size as an artifact's card (Message.svelte). */
    .brick-page {
        width: 300px;
        max-width: calc(100% - 16px);
        margin: 8px;
    }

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
        gap: 6px;
        padding: 10px 10px 10px 14px;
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
