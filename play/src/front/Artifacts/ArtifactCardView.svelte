<script lang="ts">
    import { getContext, hasContext } from "svelte";
    import LL from "../../i18n/i18n-svelte";
    import { coWebsites } from "../Stores/CoWebsiteStore";
    import { ArtifactCoWebsite } from "../WebRtc/CoWebsite/ArtifactCoWebsite";
    import type { ArtifactChat } from "./ArtifactApi";
    import { artifactBadge } from "./artifactBadge";
    import type { ArtifactCard } from "./artifactCard";
    import { ARTIFACT_CHAT_CONTEXT, type ArtifactChatOf } from "./artifactChatContext";
    import { refreshLinkedArtifactCard } from "./artifactLinkCard";
    import { openArtifactFromCard } from "./openArtifact";

    /** A bot's artifact as a card in the chat: tap it to open the artifact in the window. */
    export let card: ArtifactCard;
    /** The name of the bot that sent the message, when the card itself does not say. */
    export let makerName: string | undefined = undefined;
    /** A card for a pasted share link (game #1582): it names its maker instead of a version, and says when it is open.
        The second line never names the kind: the badge already says it (game #1494). */
    export let fromLink = false;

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
    $: badge = artifactBadge(shownCard.kind, $LL);
    $: linkMaker = shownCard.maker ?? makerName;
    $: sub =
        fromLink && linkMaker
            ? (isOpen ? $LL.chat.artifacts.linkCardLineOpen : $LL.chat.artifacts.linkCardLine)({ maker: linkMaker })
            : $LL.chat.artifacts.cardLine({ version: shownCard.version });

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

<button
    type="button"
    class="artifact-card"
    class:open={isOpen}
    aria-label={$LL.chat.artifacts.cardAria({ title: shownCard.title, version: shownCard.version })}
    data-testid="artifactCard"
    on:click={open}
>
    <span class="badge" style:background={badge.color} aria-hidden="true">{badge.label}</span>
    <span class="text">
        <span class="name">{shownCard.title}</span>
        <span class="sub">{sub}</span>
    </span>
</button>

<style>
    /* The same frame as a link's preview and the Visit card (game #1494): a bordered card inside the message, so it
       never reads as the message itself; soft violet when it is the one that is open. Its holder sets the width. */
    .artifact-card {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        min-width: 230px;
        min-height: 56px;
        box-sizing: border-box;
        margin: 0;
        padding: 8px 10px 8px 8px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        color: #fff;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .artifact-card:hover {
        background: rgba(255, 255, 255, 0.09);
    }
    .artifact-card:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    .artifact-card.open {
        outline: 2px solid rgba(167, 139, 250, 0.7);
        outline-offset: -2px;
        background: rgba(134, 41, 252, 0.14);
    }
    .badge {
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 8px;
        display: grid;
        place-items: center;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.04em;
        color: #fff;
    }
    .text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }
    .name {
        font-size: 14px;
        line-height: 20px;
        color: rgba(255, 255, 255, 0.9);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .sub {
        font-size: 12px;
        line-height: 16px;
        color: rgba(255, 255, 255, 0.6);
        margin-top: 2px;
    }
</style>
