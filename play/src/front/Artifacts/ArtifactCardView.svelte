<script lang="ts">
    import { getContext, hasContext, onDestroy } from "svelte";
    import { merge } from "rxjs";
    import LL from "../../i18n/i18n-svelte";
    import { IconApps, IconFileText, IconPhoto, IconWorld } from "../Components/Icons";
    import { coWebsites } from "../Stores/CoWebsiteStore";
    import { blackListManager } from "../WebRtc/BlackListManager";
    import { ArtifactCoWebsite } from "../WebRtc/CoWebsite/ArtifactCoWebsite";
    import type { ArtifactChat } from "./ArtifactApi";
    import { artifactKindName } from "./artifactBadge";
    import type { ArtifactCard } from "./artifactCard";
    import { ARTIFACT_CHAT_CONTEXT, type ArtifactChatOf } from "./artifactChatContext";
    import { refreshLinkedArtifactCard } from "./artifactLinkCard";
    import { cardPreview, isDrawnKind, type CardPreview } from "./artifactPreview";
    import { openArtifactFromCard } from "./openArtifact";
    import { whenLabel } from "./whenLabel";

    /** A bot's artifact as a card in the chat, a page drawn on it: tap it to open the artifact in the window. */
    export let card: ArtifactCard;
    /** The name of the bot that sent the message, when the card itself does not say. */
    export let makerName: string | undefined = undefined;
    /** A card for a pasted share link (game #1582): it names its maker instead of when it was made. */
    export let fromLink = false;
    /** On the sender's own (blue) bubble the card is darker, as a link's card is. */
    export let mine = false;
    /** Who sent the message: nothing is drawn for someone who is blocked. */
    export let senderUuid: string | undefined = undefined;

    const chatOf: ArtifactChatOf | undefined = hasContext(ARTIFACT_CHAT_CONTEXT)
        ? getContext(ARTIFACT_CHAT_CONTEXT)
        : undefined;

    $: openWindow = $coWebsites.find(
        (coWebsite): coWebsite is ArtifactCoWebsite =>
            coWebsite instanceof ArtifactCoWebsite && coWebsite.artifactId === card.id
    );
    $: shownVersion = openWindow?.version;
    /** A pasted link's card, as asked again on its last tap: the version its window opened at. Everything the card
        shows (title, kind, maker, version) is read from it, so it never names one version and opens another. */
    let tapped: ArtifactCard | undefined;
    $: shownCard = tapped?.id === card.id ? tapped : card;
    $: isOpen = openWindow !== undefined && $shownVersion === shownCard.version;

    let blockChanges = 0;
    const blocks = merge(blackListManager.onBlockStream, blackListManager.onUnBlockStream).subscribe(
        () => blockChanges++
    );
    onDestroy(() => blocks.unsubscribe());
    $: blocked = isBlocked(senderUuid, blockChanges);
    function isBlocked(uuid: string | undefined, _changes: number): boolean {
        return uuid !== undefined && blackListManager.isBlackListed(uuid);
    }

    /* The page is drawn only while its card is on screen or near it. */
    let near = false;
    let preview: CardPreview | undefined;
    let asked = false;
    let turn = 0;
    let width = 0;
    let observer: IntersectionObserver | undefined;

    function watch(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") return;
        observer = new IntersectionObserver(
            (entries) => {
                near = entries[entries.length - 1]?.isIntersecting ?? near;
            },
            { rootMargin: "200px" }
        );
        observer.observe(node);
        return { destroy: () => observer?.disconnect() };
    }

    async function ask(id: string, version: number) {
        const mine = ++turn;
        const answer = await cardPreview(id, version, shownCard.kind, chatOf?.());
        if (mine !== turn) return;
        preview = answer;
        asked = true;
    }

    $: if (near && !blocked) {
        ask(card.id, shownCard.version).catch((error) => console.error(error));
    }
    onDestroy(() => turn++);

    $: kind = shownCard.kind;
    $: kindName = artifactKindName(kind, $LL);
    $: KindIcon =
        kind === "markdown" ? IconFileText : kind === "svg" ? IconPhoto : kind === "app" ? IconApps : IconWorld;
    /* The picture's place is held from the start, so the chat doesn't jump when the page arrives. */
    $: hasPicture = !blocked && (asked ? preview?.still !== undefined : isDrawnKind(shownCard.kind));
    $: linkMaker = shownCard.maker ?? makerName;
    $: sub = line(kindName, fromLink ? linkMaker : undefined, preview?.updatedAt, shownCard.version, $LL);

    function line(
        kind: string,
        maker: string | undefined,
        updatedAt: string | undefined,
        version: number,
        texts: typeof $LL
    ): string {
        const words = texts.chat.artifacts;
        if (maker) return words.cardBy({ kind, maker });
        const when = updatedAt ? whenLabel(updatedAt) : "";
        if (!updatedAt || !when) return words.cardVersion({ kind, version });
        if (Date.now() - Date.parse(updatedAt) < 2 * 60_000) return words.cardUpdatedNow({ kind });
        return words.cardUpdated({ kind, when });
    }

    /* The page is laid out as on a narrow phone, then shrunk to the card's width. The picture keeps one shape, so a
       narrower card shows the same top part, smaller. */
    const PAGE_WIDTH = 370;
    const PAGE_HEIGHT = 221;
    $: scale = width > 0 ? width / PAGE_WIDTH : 0;

    async function open() {
        const chat: ArtifactChat | undefined = chatOf?.();
        if (fromLink) {
            // A link means the latest version: ask again on the tap, since one may have been made since it showed.
            // Refused now (the link was switched off): the window says it can't open it, as for a bot's card.
            const { id } = card;
            const latest = await refreshLinkedArtifactCard(id, chat);
            if (latest) tapped = latest;
            openArtifactFromCard(latest ?? card, chat, makerName);
            return;
        }
        openArtifactFromCard(card, chat, makerName);
    }
</script>

<div class="artifact-card" class:open={isOpen} class:mine use:watch>
    {#if hasPicture}
        <div class="picture" style:aspect-ratio="{PAGE_WIDTH} / {PAGE_HEIGHT}" bind:clientWidth={width} inert={true}>
            {#if near && preview?.still && scale}
                <!-- A still: the frame runs nothing (see stillDocument) -->
                <iframe
                    title={shownCard.title}
                    srcdoc={preview.still}
                    sandbox=""
                    referrerpolicy="no-referrer"
                    allow=""
                    tabindex="-1"
                    aria-hidden="true"
                    scrolling="no"
                    data-testid="artifactCardPicture"
                    style:width="{PAGE_WIDTH}px"
                    style:height="{PAGE_HEIGHT}px"
                    style:transform="scale({scale})"
                />
            {/if}
        </div>
    {/if}
    <!-- Its hit area covers the whole card, the picture too -->
    <button
        type="button"
        class="foot"
        class:open={isOpen}
        aria-label={$LL.chat.artifacts.cardAria({ title: shownCard.title, version: shownCard.version })}
        data-testid="artifactCard"
        on:click={open}
    >
        <span class="text">
            <span class="name" dir="auto">{shownCard.title}</span>
            <span class="sub">
                <span class="kind" aria-hidden="true"><svelte:component this={KindIcon} font-size="15" /></span>
                <span>{sub}</span>
            </span>
        </span>
        <span class="cta">{$LL.chat.artifacts.cardOpen()}</span>
    </button>
</div>

<style>
    .artifact-card {
        position: relative;
        display: flex;
        flex-direction: column;
        container-type: inline-size;
        width: 100%;
        min-width: 230px;
        box-sizing: border-box;
        overflow: hidden;
        border: 1px solid rgba(167, 139, 250, 0.26);
        border-radius: 20px;
        background: #211d30;
        box-shadow: 0 14px 34px -14px rgba(0, 0, 0, 0.7);
        color: #fff;
    }
    /* Soft violet when it is the one that is open. */
    .artifact-card.open {
        border-color: rgba(167, 139, 250, 0.75);
        background: #2a2244;
    }
    .artifact-card.mine {
        border-color: rgba(255, 255, 255, 0.24);
    }
    .artifact-card:focus-within {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    .picture {
        position: relative;
        overflow: hidden;
        background: linear-gradient(150deg, #2f2845, #1d1a2a);
    }
    .picture iframe {
        display: block;
        border: 0;
        /* The page is left to right whatever the chat is: it shrinks from its own top left corner */
        position: absolute;
        top: 0;
        left: 0;
        transform-origin: 0 0;
        pointer-events: none;
    }
    .foot {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        box-sizing: border-box;
        margin: 0;
        padding-block: 12px;
        padding-inline: 14px 12px;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .foot::after {
        content: "";
        position: absolute;
        inset: 0;
        z-index: 1;
    }
    .foot:focus-visible {
        outline: none;
    }
    .text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }
    .name {
        font-size: 15.5px;
        font-weight: 700;
        line-height: 1.25;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
        overflow-wrap: anywhere;
        text-align: start;
    }
    .sub {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 2px;
        font-size: 13.5px;
        line-height: 1.38;
        color: rgba(255, 255, 255, 0.62);
    }
    .kind {
        flex: none;
        display: grid;
        place-items: center;
    }
    .cta {
        flex: none;
        display: inline-flex;
        align-items: center;
        height: 36px;
        padding: 0 16px;
        border-radius: 99px;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
        font-size: 13.5px;
        font-weight: 700;
        white-space: nowrap;
    }
    /* A computer's chat leaves the card less room: tighter, so the line under the title stays on one line. */
    @container (max-width: 279px) {
        .foot {
            gap: 8px;
            padding-inline: 10px 8px;
        }
        .name {
            font-size: 14.5px;
        }
        .sub {
            gap: 4px;
            font-size: 12.5px;
        }
        .cta {
            padding: 0 11px;
        }
    }
</style>
